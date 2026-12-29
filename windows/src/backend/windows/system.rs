//! Phase 1: Lock screen, WTS session lock watcher, and power actions.

use std::process::Command;
use std::sync::atomic::{AtomicBool, Ordering};
use std::sync::{Arc, OnceLock};

use tokio::sync::broadcast;
use windows::core::w;
use windows::Win32::Foundation::{HWND, LPARAM, LRESULT, WPARAM};
use windows::Win32::System::LibraryLoader::GetModuleHandleW;
use windows::Win32::System::RemoteDesktop::{
    WTSRegisterSessionNotification, NOTIFY_FOR_THIS_SESSION,
};
use windows::Win32::System::Shutdown::LockWorkStation;
use windows::Win32::UI::WindowsAndMessaging::{
    CreateWindowExW, DefWindowProcW, DispatchMessageW, GetMessageW, RegisterClassW,
    TranslateMessage, HWND_MESSAGE, MSG, WM_WTSSESSION_CHANGE, WNDCLASSW, WTS_SESSION_LOCK,
    WTS_SESSION_UNLOCK,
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
            locked: Arc::new(AtomicBool::new(false)),
        }
    }

    pub fn is_locked(&self) -> bool {
        self.locked.load(Ordering::Relaxed)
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
        std::thread::spawn(|| unsafe {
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
            let _ = WTSRegisterSessionNotification(hwnd, NOTIFY_FOR_THIS_SESSION);
            let mut msg = MSG::default();
            while GetMessageW(&mut msg, None, 0, 0).as_bool() {
                let _ = TranslateMessage(&msg);
                DispatchMessageW(&msg);
            }
        });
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
            .args(["/s", "/t", "1"])
            .spawn()
            .map_err(|_| CmdErr::Unsupported)?;
        Ok(())
    }

    pub fn reboot(&self) -> Result<(), CmdErr> {
        Command::new("shutdown")
            .args(["/r", "/t", "1"])
            .spawn()
            .map_err(|_| CmdErr::Unsupported)?;
        Ok(())
    }
}

unsafe extern "system" fn wts_wnd_proc(
    hwnd: HWND,
    msg: u32,
    wparam: WPARAM,
    lparam: LPARAM,
) -> LRESULT {
    if msg == WM_WTSSESSION_CHANGE {
        if let Some(st) = WTS_STATE.get() {
            match wparam.0 as u32 {
                WTS_SESSION_LOCK => {
                    st.locked.store(true, Ordering::Relaxed);
                    let _ = st.tx.send(HostEvent::LockChanged(true));
                }
                WTS_SESSION_UNLOCK => {
                    st.locked.store(false, Ordering::Relaxed);
                    let _ = st.tx.send(HostEvent::LockChanged(false));
                }
                _ => {}
            }
        }
    }
    DefWindowProcW(hwnd, msg, wparam, lparam)
}
