//! The only resident window is a hidden Win32 message target. It must be
//! top-level to receive Explorer's TaskbarCreated broadcast after a restart.
use std::sync::OnceLock;
use std::thread;
use std::time::Duration;

use tokio::sync::{mpsc, watch};
use windows::core::{w, PCWSTR};
use windows::Win32::Foundation::{
    CloseHandle, GetLastError, ERROR_ALREADY_EXISTS, HANDLE, HWND, LPARAM, LRESULT, POINT, WPARAM,
};
use windows::Win32::Globalization::GetUserDefaultUILanguage;
use windows::Win32::System::LibraryLoader::GetModuleHandleW;
use windows::Win32::System::Registry::{
    RegDeleteKeyValueW, RegGetValueW, RegSetKeyValueW, HKEY_CURRENT_USER, REG_SZ, RRF_RT_REG_SZ,
};
use windows::Win32::System::Threading::CreateMutexW;
use windows::Win32::UI::Shell::{
    SetCurrentProcessExplicitAppUserModelID, Shell_NotifyIconW, NIF_ICON, NIF_MESSAGE, NIF_SHOWTIP,
    NIF_TIP, NIM_ADD, NIM_DELETE, NIM_SETVERSION, NINF_KEY, NIN_SELECT, NOTIFYICONDATAW,
    NOTIFYICONDATAW_0, NOTIFYICON_VERSION_4,
};
use windows::Win32::UI::WindowsAndMessaging::*;

use crate::settings::{Feature, Settings};

const CLASS: PCWSTR = w!("iiToolsTrayWindow");
const WM_TRAY: u32 = WM_APP + 1;
const WM_OPEN: u32 = WM_APP + 2;
const NIN_KEYSELECT: u32 = NIN_SELECT | NINF_KEY;
const RUN: PCWSTR = w!("Software\\Microsoft\\Windows\\CurrentVersion\\Run");
const APP: PCWSTR = w!("ii tools");

pub enum Action {
    Open,
    Pair,
    Toggle(Feature),
    Startup(bool),
    Quit,
}

struct Context {
    actions: mpsc::UnboundedSender<Action>,
    settings: watch::Receiver<Settings>,
    taskbar_created: u32,
    icon: isize,
}

static CONTEXT: OnceLock<Context> = OnceLock::new();

fn wide(s: &str) -> Vec<u16> {
    s.encode_utf16().chain(Some(0)).collect()
}

pub fn pt() -> bool {
    unsafe { GetUserDefaultUILanguage() & 0x3ff == 0x16 }
}

pub fn local(en: &'static str, br: &'static str) -> &'static str {
    if pt() {
        br
    } else {
        en
    }
}

pub fn error(message: &str) {
    let message = wide(message);
    unsafe {
        MessageBoxW(None, PCWSTR(message.as_ptr()), APP, MB_OK | MB_ICONERROR);
    }
}

pub struct Instance(HANDLE);

impl Drop for Instance {
    fn drop(&mut self) {
        unsafe {
            let _ = CloseHandle(self.0);
        }
    }
}

pub fn quit_existing() -> windows::core::Result<()> {
    unsafe {
        if let Ok(hwnd) = FindWindowW(CLASS, APP) {
            PostMessageW(hwnd, WM_CLOSE, WPARAM(0), LPARAM(0))?;
        }
    }
    Ok(())
}

/// A second launch restores the existing window, including while it's in the tray.
pub fn instance(
    background: bool,
    pair: bool,
) -> Result<Option<Instance>, Box<dyn std::error::Error>> {
    unsafe {
        let mutex = Instance(CreateMutexW(
            None,
            false,
            w!("Local\\dev.ii.tools.windows"),
        )?);
        if GetLastError() != ERROR_ALREADY_EXISTS {
            let _ = SetCurrentProcessExplicitAppUserModelID(w!("dev.ii.tools.windows"));
            register_app();
            return Ok(Some(mutex));
        }
        if background && !pair {
            return Ok(None);
        }
        for _ in 0..40 {
            if let Ok(hwnd) = FindWindowW(CLASS, APP) {
                let mut pid = 0;
                GetWindowThreadProcessId(hwnd, Some(&mut pid));
                let _ = AllowSetForegroundWindow(pid);
                PostMessageW(hwnd, WM_OPEN, WPARAM(pair as usize), LPARAM(0))?;
                return Ok(None);
            }
            thread::sleep(Duration::from_millis(50));
        }
    }
    Err(local(
        "ii tools is already starting.",
        "O ii tools já está iniciando.",
    )
    .into())
}

/// Windows only shows notifications of an app it knows. `setup.iss` writes the same
/// two values, and the portable app has nothing else to do it.
fn register_app() {
    let Ok(exe) = std::env::current_exe() else {
        return;
    };
    let logo = exe.with_file_name("ui").join("logo.png");
    for (name, value) in [
        (w!("DisplayName"), "ii tools".to_string()),
        (w!("IconUri"), logo.display().to_string()),
    ] {
        let value = wide(&value);
        let result = unsafe {
            RegSetKeyValueW(
                HKEY_CURRENT_USER,
                w!("Software\\Classes\\AppUserModelId\\dev.ii.tools.windows"),
                name,
                REG_SZ.0,
                Some(value.as_ptr().cast()),
                (value.len() * 2) as u32,
            )
        };
        if result.is_err() {
            eprintln!("[notifications] cannot register the app: {result:?}");
        }
    }
}

pub fn startup() -> bool {
    unsafe { RegGetValueW(HKEY_CURRENT_USER, RUN, APP, RRF_RT_REG_SZ, None, None, None).is_ok() }
}

pub fn set_startup(on: bool, port: u16) -> std::io::Result<()> {
    if startup() == on {
        return Ok(());
    }
    let result = unsafe {
        if on {
            let path = std::env::current_exe()?;
            let cmd = wide(&format!(
                r#""{}" --background --port {port}"#,
                path.display()
            ));
            RegSetKeyValueW(
                HKEY_CURRENT_USER,
                RUN,
                APP,
                REG_SZ.0,
                Some(cmd.as_ptr().cast()),
                (cmd.len() * 2) as u32,
            )
        } else {
            RegDeleteKeyValueW(HKEY_CURRENT_USER, RUN, APP)
        }
    };
    if result.is_ok() {
        Ok(())
    } else {
        Err(std::io::Error::from_raw_os_error(result.0 as i32))
    }
}

pub struct Tray {
    hwnd: isize,
    worker: Option<thread::JoinHandle<()>>,
}

impl Drop for Tray {
    fn drop(&mut self) {
        unsafe {
            let _ = PostMessageW(HWND(self.hwnd as _), WM_CLOSE, WPARAM(0), LPARAM(0));
        }
        if let Some(worker) = self.worker.take() {
            let _ = worker.join();
        }
    }
}

pub fn start(
    settings: watch::Receiver<Settings>,
    actions: mpsc::UnboundedSender<Action>,
) -> Result<Tray, Box<dyn std::error::Error>> {
    let (started, ready) = std::sync::mpsc::sync_channel(1);
    let worker = thread::Builder::new()
        .name("ii-tray".into())
        .spawn(move || unsafe {
            let result = create(settings, actions);
            let Ok(hwnd) = result else {
                let _ = started.send(Err(result.unwrap_err()));
                return;
            };
            let _ = started.send(Ok(hwnd.0 as isize));
            let mut msg = MSG::default();
            while GetMessageW(&mut msg, None, 0, 0).0 > 0 {
                let _ = TranslateMessage(&msg);
                DispatchMessageW(&msg);
            }
        })?;
    Ok(Tray {
        hwnd: ready.recv()??,
        worker: Some(worker),
    })
}

unsafe fn create(
    settings: watch::Receiver<Settings>,
    actions: mpsc::UnboundedSender<Action>,
) -> windows::core::Result<HWND> {
    let instance = GetModuleHandleW(None)?;
    // MAKEINTRESOURCEW(1) is the first icon group emitted by winresource.
    let icon = LoadImageW(
        instance,
        PCWSTR(std::ptr::without_provenance(1)),
        IMAGE_ICON,
        GetSystemMetrics(SM_CXSMICON),
        GetSystemMetrics(SM_CYSMICON),
        LR_SHARED,
    )?;
    let wc = WNDCLASSW {
        lpfnWndProc: Some(procedure),
        hInstance: instance.into(),
        hIcon: HICON(icon.0),
        lpszClassName: CLASS,
        ..Default::default()
    };
    if RegisterClassW(&wc) == 0 {
        return Err(windows::core::Error::from_win32());
    }
    let _ = CONTEXT.set(Context {
        actions,
        settings,
        icon: icon.0 as isize,
        taskbar_created: RegisterWindowMessageW(w!("TaskbarCreated")),
    });
    let hwnd = CreateWindowExW(
        Default::default(),
        CLASS,
        APP,
        WS_POPUP,
        0,
        0,
        0,
        0,
        None,
        None,
        instance,
        None,
    )?;
    add_icon(hwnd);
    Ok(hwnd)
}

unsafe fn icon_data(hwnd: HWND) -> NOTIFYICONDATAW {
    let mut data = NOTIFYICONDATAW {
        cbSize: std::mem::size_of::<NOTIFYICONDATAW>() as u32,
        hWnd: hwnd,
        uID: 1,
        uCallbackMessage: WM_TRAY,
        uFlags: NIF_ICON | NIF_MESSAGE | NIF_TIP | NIF_SHOWTIP,
        hIcon: HICON(CONTEXT.get().unwrap().icon as _),
        Anonymous: NOTIFYICONDATAW_0 {
            uVersion: NOTIFYICON_VERSION_4,
        },
        ..Default::default()
    };
    let tip = wide("ii tools");
    data.szTip[..tip.len()].copy_from_slice(&tip);
    data
}

unsafe fn add_icon(hwnd: HWND) {
    let data = icon_data(hwnd);
    if Shell_NotifyIconW(NIM_ADD, &data).as_bool() {
        let _ = Shell_NotifyIconW(NIM_SETVERSION, &data);
    }
}

unsafe fn menu(hwnd: HWND, ctx: &Context, coords: WPARAM) {
    let Ok(menu) = CreatePopupMenu() else { return };
    let add = |id: usize, text: &str, on: bool| {
        let flags = if on {
            MF_STRING | MF_CHECKED
        } else {
            MF_STRING
        };
        let _ = AppendMenuW(menu, flags, id, PCWSTR(wide(text).as_ptr()));
    };
    let separator = || {
        let _ = AppendMenuW(menu, MF_SEPARATOR, 0, None);
    };
    add(1, local("Open ii tools", "Abrir ii tools"), false);
    add(2, local("Pair a phone…", "Parear celular…"), false);
    separator();
    let settings = ctx.settings.borrow().clone();
    for (i, feature) in Feature::ALL.iter().enumerate() {
        add(10 + i, feature.label(pt()), settings.enabled(*feature));
    }
    separator();
    let auto = startup();
    add(
        3,
        local("Start with Windows", "Iniciar com o Windows"),
        auto,
    );
    add(4, local("Quit ii tools", "Sair do ii tools"), false);
    let mut pt = POINT {
        x: coords.0 as i16 as i32,
        y: (coords.0 >> 16) as i16 as i32,
    };
    if pt.x == -1 && pt.y == -1 {
        let _ = GetCursorPos(&mut pt);
    }
    let _ = SetForegroundWindow(hwnd);
    let id = TrackPopupMenu(
        menu,
        TPM_RETURNCMD | TPM_NONOTIFY | TPM_RIGHTBUTTON | TPM_BOTTOMALIGN,
        pt.x,
        pt.y,
        0,
        hwnd,
        None,
    )
    .0;
    let _ = PostMessageW(hwnd, WM_NULL, WPARAM(0), LPARAM(0));
    let _ = DestroyMenu(menu);
    let action = match id {
        1 => Action::Open,
        2 => Action::Pair,
        3 => Action::Startup(!auto),
        4 => Action::Quit,
        i if i >= 10 && i < 10 + Feature::ALL.len() as i32 => {
            Action::Toggle(Feature::ALL[i as usize - 10])
        }
        _ => return,
    };
    let _ = ctx.actions.send(action);
}

unsafe extern "system" fn procedure(hwnd: HWND, msg: u32, wp: WPARAM, lp: LPARAM) -> LRESULT {
    let Some(ctx) = CONTEXT.get() else {
        return DefWindowProcW(hwnd, msg, wp, lp);
    };
    match msg {
        WM_TRAY => match lp.0 as u32 & 0xffff {
            NIN_SELECT | NIN_KEYSELECT => {
                let _ = ctx.actions.send(Action::Open);
            }
            WM_CONTEXTMENU => menu(hwnd, ctx, wp),
            _ => {}
        },
        WM_OPEN => {
            let _ = ctx.actions.send(if wp.0 == 1 {
                Action::Pair
            } else {
                Action::Open
            });
        }
        WM_DESTROY => {
            let _ = Shell_NotifyIconW(NIM_DELETE, &icon_data(hwnd));
            let _ = ctx.actions.send(Action::Quit);
            PostQuitMessage(0);
        }
        m if m != 0 && m == ctx.taskbar_created => add_icon(hwnd),
        _ => return DefWindowProcW(hwnd, msg, wp, lp),
    }
    LRESULT(0)
}
