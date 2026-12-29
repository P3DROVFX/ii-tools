//! Phase 1: Windows 11 Clipboard & Clipboard History (`Win+V`).
//!
//! Planned APIs:
//! - Win32 `AddClipboardFormatListener` (WM_CLIPBOARDUPDATE on hidden message window) for instant push
//! - Win32 `OpenClipboard` / `SetClipboardData` (`CF_UNICODETEXT`, `CF_DIB`) with echo suppression
//! - WinRT `Windows::ApplicationModel::DataTransfer::Clipboard::GetHistoryItemsAsync` for `clipHistory`

use crate::protocol::CmdErr;

pub struct ClipboardController;

impl ClipboardController {
    pub fn new() -> Self {
        Self
    }

    pub fn set_text(&self, _text: &str) -> Result<(), CmdErr> {
        Err(CmdErr::Unsupported)
    }
}
