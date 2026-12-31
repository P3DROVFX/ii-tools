//! Phase 1: Lock screen, WTS session lock watcher, and power actions.

use std::os::windows::process::CommandExt;
use std::process::Command;
use std::sync::atomic::{AtomicBool, Ordering};
use std::sync::{Arc, OnceLock};

use tokio::sync::broadcast;
use windows::core::{w, PWSTR};
use windows::Win32::Foundation::{HANDLE, HWND, LPARAM, LRESULT, WPARAM};
use windows::Win32::System::LibraryLoader::GetModuleHandleW;
use windows::Win32::System::RemoteDesktop::{
    ProcessIdToSessionId, WTSActive, WTSFreeMemory, WTSGetActiveConsoleSessionId,
    WTSQuerySessionInformationW, WTSRegisterSessionNotification, WTSSessionInfoEx,
    NOTIFY_FOR_THIS_SESSION, WTSINFOEXW, WTS_CURRENT_SERVER_HANDLE, WTS_CURRENT_SESSION,
    WTS_SESSIONSTATE_UNLOCK,
};
use windows::Win32::System::Shutdown::LockWorkStation;
use windows::Win32::System::StationsAndDesktops::{
    CloseDesktop, GetUserObjectInformationW, OpenInputDesktop, DESKTOP_READOBJECTS, UOI_NAME,
};
use windows::Win32::System::Threading::CREATE_NO_WINDOW;
use windows::Win32::UI::WindowsAndMessaging::{
    CreateWindowExW, DefWindowProcW, DispatchMessageW, GetMessageW, RegisterClassW,
    TranslateMessage, HWND_MESSAGE, MSG, WM_WTSSESSION_CHANGE, WNDCLASSW, WTS_CONSOLE_CONNECT,
    WTS_CONSOLE_DISCONNECT, WTS_REMOTE_CONNECT, WTS_REMOTE_DISCONNECT, WTS_SESSION_LOCK,
    WTS_SESSION_LOGOFF, WTS_SESSION_UNLOCK,
};

use crate::protocol::{CmdErr, HostEvent};

struct WtsWatcherState {
    locked: Arc<AtomicBool>,
    tx: broadcast::Sender<HostEvent>,
}

static WTS_STATE: OnceLock<WtsWatcherState> = OnceLock::new();

pub struct SystemController {
    locked: Arc<AtomicBool>,
}

impl SystemController {
    pub fn new() -> Self {
        Self {
            locked: Arc::new(AtomicBool::new(true)),
        }
    }

    pub fn is_locked(&self) -> bool {
        self.locked.load(Ordering::Relaxed)
    }

    pub fn lock_flag(&self) -> Arc<AtomicBool> {
        self.locked.clone()
    }

    pub fn start_watcher(&self, tx: broadcast::Sender<HostEvent>) {
        if WTS_STATE
            .set(WtsWatcherState {
                locked: self.locked.clone(),
                tx,
            })
            .is_err()
        {
            return;
        }
        let (ready, wait) = std::sync::mpsc::sync_channel(1);
        std::thread::spawn(move || unsafe {
            let hinstance = GetModuleHandleW(None).unwrap_or_default();
            let class_name = w!("iiToolsWtsWatcher");
            let wc = WNDCLASSW {
                lpfnWndProc: Some(wts_wnd_proc),
                hInstance: hinstance.into(),
                lpszClassName: class_name,
                ..Default::default()
            };
            RegisterClassW(&wc);
            let Ok(hwnd) = CreateWindowExW(
                Default::default(),
                class_name,
                w!(""),
                Default::default(),
                0,
                0,
                0,
                0,
                HWND_MESSAGE,
                None,
                hinstance,
                None,
            ) else {
                return;
            };
            if WTSRegisterSessionNotification(hwnd, NOTIFY_FOR_THIS_SESSION).is_err() {
                return;
            }
            // The first connection can arrive long after Windows was locked.
            if let Some(st) = WTS_STATE.get() {
                st.locked.store(session_locked(), Ordering::Relaxed);
            }
            let _ = ready.send(());
            let mut msg = MSG::default();
            while GetMessageW(&mut msg, None, 0, 0).0 > 0 {
                let _ = TranslateMessage(&msg);
                DispatchMessageW(&msg);
            }
        });
        let _ = wait.recv();
    }

    pub fn lock_screen(&self) -> Result<(), CmdErr> {
        if self.is_locked() {
            return Err(CmdErr::Locked);
        }
        unsafe { LockWorkStation() }.map_err(|_| CmdErr::Unsupported)?;
        self.locked.store(true, Ordering::Relaxed);
        Ok(())
    }

    pub fn power_off(&self) -> Result<(), CmdErr> {
        Command::new("shutdown")
            .creation_flags(CREATE_NO_WINDOW.0)
            .args(["/s", "/t", "1"])
            .spawn()
            .map_err(|_| CmdErr::Unsupported)?;
        Ok(())
    }

    pub fn reboot(&self) -> Result<(), CmdErr> {
        Command::new("shutdown")
            .creation_flags(CREATE_NO_WINDOW.0)
            .args(["/r", "/t", "1"])
            .spawn()
            .map_err(|_| CmdErr::Unsupported)?;
        Ok(())
    }
}

unsafe fn session_locked() -> bool {
    let mut buf = PWSTR::null();
    let mut bytes = 0;
    if WTSQuerySessionInformationW(
        WTS_CURRENT_SERVER_HANDLE,
        WTS_CURRENT_SESSION,
        WTSSessionInfoEx,
        &mut buf,
        &mut bytes,
    )
    .is_err()
        || buf.is_null()
    {
        return !active_input_desktop();
    }
    let locked = bytes < std::mem::size_of::<WTSINFOEXW>() as u32 || {
        let info = &*buf.0.cast::<WTSINFOEXW>();
        info.Level != 1
            || info.Data.WTSInfoExLevel1.SessionState != WTSActive
            || info.Data.WTSInfoExLevel1.SessionFlags as u32 != WTS_SESSIONSTATE_UNLOCK
    };
    WTSFreeMemory(buf.0.cast());
    locked
}

// Some environments provide WTS events but not WTSSessionInfoEx. Only the
// active console's ordinary input desktop is safe to treat as unlocked.
unsafe fn active_input_desktop() -> bool {
    let mut session = 0;
    if ProcessIdToSessionId(std::process::id(), &mut session).is_err()
        || session != WTSGetActiveConsoleSessionId()
    {
        return false;
    }
    let Ok(desktop) = OpenInputDesktop(Default::default(), false, DESKTOP_READOBJECTS) else {
        return false;
    };
    let mut name = [0u16; 64];
    let got_name = GetUserObjectInformationW(
        HANDLE(desktop.0),
        UOI_NAME,
        Some(name.as_mut_ptr().cast()),
        std::mem::size_of_val(&name) as u32,
        None,
    )
    .is_ok();
    let _ = CloseDesktop(desktop);
    let len = name.iter().position(|&c| c == 0).unwrap_or(name.len());
    got_name && String::from_utf16_lossy(&name[..len]).eq_ignore_ascii_case("Default")
}

unsafe extern "system" fn wts_wnd_proc(
    hwnd: HWND,
    msg: u32,
    wparam: WPARAM,
    lparam: LPARAM,
) -> LRESULT {
    if msg == WM_WTSSESSION_CHANGE {
        if let Some(st) = WTS_STATE.get() {
            let locked = match wparam.0 as u32 {
                WTS_SESSION_LOCK
                | WTS_CONSOLE_DISCONNECT
                | WTS_REMOTE_DISCONNECT
                | WTS_SESSION_LOGOFF => true,
                WTS_SESSION_UNLOCK => false,
                WTS_CONSOLE_CONNECT | WTS_REMOTE_CONNECT => session_locked(),
                _ => return DefWindowProcW(hwnd, msg, wparam, lparam),
            };
            st.locked.store(locked, Ordering::Relaxed);
            let _ = st.tx.send(HostEvent::LockChanged(locked));
        }
    }
    DefWindowProcW(hwnd, msg, wparam, lparam)
}
