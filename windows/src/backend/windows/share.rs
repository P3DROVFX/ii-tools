//! Phase 1: Share targets (`browser`, `downloads`) and Wallpaper (`SPI_SETDESKWALLPAPER`).
//!
//! Planned Win32 APIs:
//! - `ShellExecuteW` (`"open"`) for `http(s)` URLs
//! - `SHGetKnownFolderPath(FOLDERID_Downloads)` for received files
//! - `SystemParametersInfoW(SPI_SETDESKWALLPAPER, ...)` for `wallpaper`

use crate::protocol::CmdErr;

pub struct ShareController;

impl ShareController {
    pub fn new() -> Self {
        Self
    }

    pub fn open_url(&self, url: &str) -> Result<(), CmdErr> {
        if !url.starts_with("http://") && !url.starts_with("https://") {
            return Err(CmdErr::BadArg);
        }
        Err(CmdErr::Unsupported)
    }
}
