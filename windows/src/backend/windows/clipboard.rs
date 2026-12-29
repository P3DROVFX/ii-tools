//! Phase 1: Windows 11 Clipboard & History (`AddClipboardFormatListener` + Win32 `CF_UNICODETEXT`).

use std::sync::{Arc, Mutex, OnceLock};

use tokio::sync::broadcast;
use windows::core::w;
use windows::Win32::Foundation::{HANDLE, HGLOBAL, HWND, LPARAM, LRESULT, WPARAM};
use windows::Win32::System::DataExchange::{
    AddClipboardFormatListener, CloseClipboard, EmptyClipboard, GetClipboardData, OpenClipboard,
    SetClipboardData,
};
use windows::Win32::System::LibraryLoader::GetModuleHandleW;
use windows::Win32::System::Memory::{GlobalAlloc, GlobalLock, GlobalUnlock, GMEM_MOVEABLE};
use windows::Win32::UI::WindowsAndMessaging::{
    CreateWindowExW, DefWindowProcW, DispatchMessageW, GetMessageW, RegisterClassW,
    TranslateMessage, HWND_MESSAGE, MSG, WM_CLIPBOARDUPDATE, WNDCLASSW,
};

use crate::protocol::{ClipHistoryItem, CmdErr, HostEvent};

const CF_UNICODETEXT: u32 = 13;

struct ClipShared {
    last_internal: Mutex<Option<String>>,
    history: Mutex<Vec<ClipHistoryItem>>,
    next_id: Mutex<u64>,
    tx: OnceLock<broadcast::Sender<HostEvent>>,
}

static CLIP_SHARED: OnceLock<Arc<ClipShared>> = OnceLock::new();

pub struct ClipboardController {
    shared: Arc<ClipShared>,
}

impl ClipboardController {
    pub fn new() -> Self {
        let shared = CLIP_SHARED
            .get_or_init(|| {
                Arc::new(ClipShared {
                    last_internal: Mutex::new(None),
                    history: Mutex::new(Vec::new()),
                    next_id: Mutex::new(1),
                    tx: OnceLock::new(),
                })
            })
            .clone();
        Self { shared }
    }

    pub fn start_watcher(&self, tx: broadcast::Sender<HostEvent>) {
        if self.shared.tx.set(tx).is_err() {
            return;
        }
        std::thread::spawn(|| unsafe {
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
            let _ = AddClipboardFormatListener(hwnd);
            let mut msg = MSG::default();
            while GetMessageW(&mut msg, None, 0, 0).as_bool() {
                let _ = TranslateMessage(&msg);
                DispatchMessageW(&msg);
            }
        });
    }

    pub fn set_text(&self, text: &str) -> Result<(), CmdErr> {
        *self.shared.last_internal.lock().unwrap() = Some(text.to_string());
        write_clipboard_text(text)?;
        self.record_history(text);
        Ok(())
    }

    pub fn history(&self, offset: usize, limit: usize) -> (usize, Vec<ClipHistoryItem>) {
        let list = self.shared.history.lock().unwrap();
        let total = list.len();
        let items = list.iter().skip(offset).take(limit).cloned().collect();
        (total, items)
    }

    pub fn history_item(&self, id: &str) -> Option<String> {
        self.shared
            .history
            .lock()
            .unwrap()
            .iter()
            .find(|i| i.id == id)
            .map(|i| i.text.clone())
    }

    fn record_history(&self, text: &str) {
        if text.is_empty() {
            return;
        }
        let mut list = self.shared.history.lock().unwrap();
        if list.first().map(|i| i.text.as_str()) == Some(text) {
            return;
        }
        let mut seq = self.shared.next_id.lock().unwrap();
        let id = seq.to_string();
        *seq += 1;
        list.insert(
            0,
            ClipHistoryItem {
                id,
                text: text.chars().take(200).collect(),
                image: false,
                pinned: false,
            },
        );
        list.truncate(100);
    }
}

fn write_clipboard_text(text: &str) -> Result<(), CmdErr> {
    let wide: Vec<u16> = text.encode_utf16().chain(Some(0)).collect();
    let byte_len = wide.len() * std::mem::size_of::<u16>();
    unsafe {
        OpenClipboard(None).map_err(|_| CmdErr::Write)?;
        let res = (|| -> Result<(), CmdErr> {
            EmptyClipboard().map_err(|_| CmdErr::Write)?;
            let hmem: HGLOBAL = GlobalAlloc(GMEM_MOVEABLE, byte_len).map_err(|_| CmdErr::Write)?;
            let ptr = GlobalLock(hmem) as *mut u16;
            if ptr.is_null() {
                return Err(CmdErr::Write);
            }
            std::ptr::copy_nonoverlapping(wide.as_ptr(), ptr, wide.len());
            let _ = GlobalUnlock(hmem);
            SetClipboardData(CF_UNICODETEXT, HANDLE(hmem.0)).map_err(|_| CmdErr::Write)?;
            Ok(())
        })();
        let _ = CloseClipboard();
        res
    }
}

fn read_clipboard_text() -> Option<String> {
    unsafe {
        OpenClipboard(None).ok()?;
        let out = (|| -> Option<String> {
            let handle = GetClipboardData(CF_UNICODETEXT).ok()?;
            let hmem = HGLOBAL(handle.0);
            let ptr = GlobalLock(hmem) as *const u16;
            if ptr.is_null() {
                return None;
            }
            let mut len = 0usize;
            while *ptr.add(len) != 0 {
                len += 1;
                if len > 1_000_000 {
                    break;
                }
            }
            let slice = std::slice::from_raw_parts(ptr, len);
            let text = String::from_utf16_lossy(slice);
            let _ = GlobalUnlock(hmem);
            Some(text)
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
        if let Some(shared) = CLIP_SHARED.get() {
            if let Some(text) = read_clipboard_text() {
                // Suppress echo if we just wrote this exact text from the phone.
                let is_echo = {
                    let mut last = shared.last_internal.lock().unwrap();
                    if last.as_deref() == Some(text.as_str()) {
                        *last = None;
                        true
                    } else {
                        false
                    }
                };
                if !is_echo && !text.is_empty() {
                    let mut list = shared.history.lock().unwrap();
                    if list.first().map(|i| i.text.as_str()) != Some(text.as_str()) {
                        let mut seq = shared.next_id.lock().unwrap();
                        let id = seq.to_string();
                        *seq += 1;
                        list.insert(
                            0,
                            ClipHistoryItem {
                                id,
                                text: text.chars().take(200).collect(),
                                image: false,
                                pinned: false,
                            },
                        );
                        list.truncate(100);
                    }
                    drop(list);
                    if let Some(tx) = shared.tx.get() {
                        let _ = tx.send(HostEvent::ClipboardText(text));
                        let _ = tx.send(HostEvent::ClipboardHistoryChanged);
                    }
                }
            }
        }
    }
    DefWindowProcW(hwnd, msg, wparam, lparam)
}
