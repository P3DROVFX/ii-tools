//! Read CF_UNICODETEXT only while clipboard sharing is enabled and a phone
//! is connected. Keep previews separate from the text returned on selection.
use std::sync::atomic::{AtomicBool, AtomicIsize, Ordering};
use std::sync::{Arc, Mutex, OnceLock};

use tokio::sync::broadcast;
use windows::core::w;
use windows::Win32::Foundation::{GlobalFree, HANDLE, HGLOBAL, HWND, LPARAM, LRESULT, WPARAM};
use windows::Win32::System::DataExchange::{
    AddClipboardFormatListener, CloseClipboard, EmptyClipboard, GetClipboardData, OpenClipboard,
    SetClipboardData,
};
use windows::Win32::System::LibraryLoader::GetModuleHandleW;
use windows::Win32::System::Memory::{
    GlobalAlloc, GlobalLock, GlobalSize, GlobalUnlock, GMEM_MOVEABLE,
};
use windows::Win32::UI::WindowsAndMessaging::{
    CreateWindowExW, DefWindowProcW, DispatchMessageW, GetMessageW, RegisterClassW,
    TranslateMessage, HWND_MESSAGE, MSG, WM_CLIPBOARDUPDATE, WNDCLASSW,
};

use crate::protocol::{ClipHistoryItem, CmdErr, HostEvent};

const CF_UNICODETEXT: u32 = 13;
const MAX_TEXT: usize = 1024 * 1024;

#[derive(Default)]
struct History {
    active: bool,
    last_internal: Option<String>,
    entries: Vec<(String, String)>,
    next_id: u64,
}

impl History {
    fn record(&mut self, text: &str) {
        if !self.active || text.is_empty() || self.entries.first().is_some_and(|(_, t)| t == text) {
            return;
        }
        self.next_id += 1;
        self.entries
            .insert(0, (self.next_id.to_string(), text.to_owned()));
        let mut bytes = 0;
        let count = self
            .entries
            .iter()
            .take(100)
            .take_while(|(_, text)| {
                bytes += text.len();
                bytes <= 2 * MAX_TEXT
            })
            .count();
        self.entries.truncate(count);
    }
}

struct Watcher {
    locked: Arc<AtomicBool>,
    tx: broadcast::Sender<HostEvent>,
}

static WATCHER: OnceLock<Watcher> = OnceLock::new();
static HISTORY: Mutex<History> = Mutex::new(History {
    active: false,
    last_internal: None,
    entries: Vec::new(),
    next_id: 0,
});
static OWNER: AtomicIsize = AtomicIsize::new(0);

pub struct ClipboardController;

impl ClipboardController {
    pub fn new() -> Self {
        Self
    }

    pub fn start_watcher(&self, tx: broadcast::Sender<HostEvent>, locked: Arc<AtomicBool>) {
        if WATCHER.set(Watcher { tx, locked }).is_err() {
            return;
        }
        let (ready, wait) = std::sync::mpsc::sync_channel(1);
        std::thread::spawn(move || unsafe {
            let hinstance = GetModuleHandleW(None).unwrap_or_default();
            let class_name = w!("iiToolsClipWatcher");
            let wc = WNDCLASSW {
                lpfnWndProc: Some(clip_wnd_proc),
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
            OWNER.store(hwnd.0 as isize, Ordering::Release);
            let _ = AddClipboardFormatListener(hwnd);
            let _ = ready.send(());
            let mut msg = MSG::default();
            while GetMessageW(&mut msg, None, 0, 0).0 > 0 {
                let _ = TranslateMessage(&msg);
                DispatchMessageW(&msg);
            }
        });
        let _ = wait.recv();
    }

    pub fn set_active(&self, on: bool) {
        let mut history = HISTORY.lock().unwrap();
        history.active = on;
        if !on {
            history.entries.clear();
            history.last_internal = None;
        }
    }

    pub fn set_text(&self, text: &str) -> Result<(), CmdErr> {
        if text.len() > MAX_TEXT {
            return Err(CmdErr::TooLarge);
        }
        let owner = HWND(OWNER.load(Ordering::Acquire) as _);
        if owner.0.is_null() {
            return Err(CmdErr::Write);
        }
        HISTORY.lock().unwrap().last_internal = Some(text.to_string());
        let result = write_clipboard_text(owner, text);
        let mut history = HISTORY.lock().unwrap();
        if result.is_ok() {
            history.record(text);
        } else {
            history.last_internal = None;
        }
        result
    }

    pub fn history(&self, offset: usize, limit: usize) -> (usize, Vec<ClipHistoryItem>) {
        let history = HISTORY.lock().unwrap();
        let items = history
            .entries
            .iter()
            .skip(offset)
            .take(limit)
            .map(|(id, text)| ClipHistoryItem {
                id: id.clone(),
                text: text.chars().take(200).collect(),
                image: false,
                pinned: false,
            })
            .collect();
        (history.entries.len(), items)
    }

    pub fn history_item(&self, id: &str) -> Option<String> {
        HISTORY
            .lock()
            .unwrap()
            .entries
            .iter()
            .find(|(key, _)| key == id)
            .map(|(_, text)| text.clone())
    }
}

fn write_clipboard_text(owner: HWND, text: &str) -> Result<(), CmdErr> {
    let wide: Vec<u16> = text.encode_utf16().chain(Some(0)).collect();
    let byte_len = wide.len() * std::mem::size_of::<u16>();
    unsafe {
        // EmptyClipboard needs a non-null owner for subsequent SetClipboardData.
        OpenClipboard(owner).map_err(|_| CmdErr::Write)?;
        let res = (|| -> Result<(), CmdErr> {
            let hmem = GlobalAlloc(GMEM_MOVEABLE, byte_len).map_err(|_| CmdErr::Write)?;
            let ptr = GlobalLock(hmem) as *mut u16;
            if ptr.is_null() {
                let _ = GlobalFree(hmem);
                return Err(CmdErr::Write);
            }
            std::ptr::copy_nonoverlapping(wide.as_ptr(), ptr, wide.len());
            let _ = GlobalUnlock(hmem);
            if EmptyClipboard().is_err()
                || SetClipboardData(CF_UNICODETEXT, HANDLE(hmem.0)).is_err()
            {
                let _ = GlobalFree(hmem);
                return Err(CmdErr::Write);
            }
            Ok(())
        })();
        let _ = CloseClipboard();
        res
    }
}

fn read_clipboard_text(hwnd: HWND) -> Option<String> {
    unsafe {
        OpenClipboard(hwnd).ok()?;
        let out = (|| -> Option<String> {
            let handle = GetClipboardData(CF_UNICODETEXT).ok()?;
            let hmem = HGLOBAL(handle.0);
            let units = GlobalSize(hmem) / std::mem::size_of::<u16>();
            if units == 0 || units > MAX_TEXT + 1 {
                return None;
            }
            let ptr = GlobalLock(hmem) as *const u16;
            if ptr.is_null() {
                return None;
            }
            let slice = std::slice::from_raw_parts(ptr, units);
            let text = slice
                .iter()
                .position(|&c| c == 0)
                .map(|n| String::from_utf16_lossy(&slice[..n]));
            let _ = GlobalUnlock(hmem);
            // A manually copied pairing link must not be fanned out to existing peers.
            text.filter(|t| {
                t.len() <= MAX_TEXT && !t.is_empty() && !t.starts_with("iilink://pair?")
            })
        })();
        let _ = CloseClipboard();
        out
    }
}

unsafe extern "system" fn clip_wnd_proc(
    hwnd: HWND,
    msg: u32,
    wparam: WPARAM,
    lparam: LPARAM,
) -> LRESULT {
    if msg == WM_CLIPBOARDUPDATE {
        if let Some(watcher) = WATCHER.get() {
            if HISTORY.lock().unwrap().active && !watcher.locked.load(Ordering::Relaxed) {
                if let Some(text) = read_clipboard_text(hwnd) {
                    let mut history = HISTORY.lock().unwrap();
                    if history.active && history.last_internal.take().as_deref() != Some(&text) {
                        history.record(&text);
                        drop(history);
                        let _ = watcher.tx.send(HostEvent::ClipboardText(text));
                        let _ = watcher.tx.send(HostEvent::ClipboardHistoryChanged);
                    }
                }
            }
        }
    }
    DefWindowProcW(hwnd, msg, wparam, lparam)
}
