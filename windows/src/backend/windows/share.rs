//! Phase 1: Share targets (`browser`, `downloads`) and Wallpaper (`SPI_SETDESKWALLPAPER`).

use std::ffi::OsStr;
use std::fs;
use std::os::windows::ffi::OsStrExt;
use std::path::{Path, PathBuf};

use windows::core::{w, PCWSTR};
use windows::Win32::UI::Shell::ShellExecuteW;
use windows::Win32::UI::WindowsAndMessaging::{
    SystemParametersInfoW, SPIF_SENDCHANGE, SPIF_UPDATEINIFILE, SPI_SETDESKWALLPAPER, SW_SHOWNORMAL,
};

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
        let wide: Vec<u16> = OsStr::new(url).encode_wide().chain(Some(0)).collect();
        let res = unsafe {
            ShellExecuteW(
                None,
                w!("open"),
                PCWSTR(wide.as_ptr()),
                None,
                None,
                SW_SHOWNORMAL,
            )
        };
        if (res.0 as isize) <= 32 {
            return Err(CmdErr::Unsupported);
        }
        Ok(())
    }

    pub fn save_to_downloads(&self, name: &str, part_path: &Path) -> Result<(), CmdErr> {
        let safe_name = Path::new(name)
            .file_name()
            .and_then(OsStr::to_str)
            .unwrap_or("file");
        let downloads = downloads_dir();
        fs::create_dir_all(&downloads).map_err(|_| CmdErr::Write)?;
        let dest = unique_path(&downloads, safe_name);
        fs::rename(part_path, &dest)
            .or_else(|_| {
                fs::copy(part_path, &dest)?;
                fs::remove_file(part_path)
            })
            .map_err(|_| CmdErr::Write)?;
        Ok(())
    }

    pub fn set_wallpaper(&self, name: &str, part_path: &Path) -> Result<(), CmdErr> {
        let safe_name = Path::new(name)
            .file_name()
            .and_then(OsStr::to_str)
            .unwrap_or("wallpaper.jpg");
        let wall_dir = wallpapers_dir();
        fs::create_dir_all(&wall_dir).map_err(|_| CmdErr::Write)?;
        let dest = unique_path(&wall_dir, &format!("phone-{safe_name}"));
        fs::rename(part_path, &dest)
            .or_else(|_| {
                fs::copy(part_path, &dest)?;
                fs::remove_file(part_path)
            })
            .map_err(|_| CmdErr::Write)?;

        let wide: Vec<u16> = dest.as_os_str().encode_wide().chain(Some(0)).collect();
        unsafe {
            SystemParametersInfoW(
                SPI_SETDESKWALLPAPER,
                0,
                Some(wide.as_ptr() as *mut _),
                SPIF_UPDATEINIFILE | SPIF_SENDCHANGE,
            )
        }
        .map_err(|_| CmdErr::Write)?;
        Ok(())
    }
}

fn downloads_dir() -> PathBuf {
    if let Ok(profile) = std::env::var("USERPROFILE") {
        PathBuf::from(profile).join("Downloads")
    } else {
        PathBuf::from("Downloads")
    }
}

fn wallpapers_dir() -> PathBuf {
    if let Ok(local) = std::env::var("LOCALAPPDATA") {
        PathBuf::from(local).join("ii-tools").join("wallpapers")
    } else {
        PathBuf::from("wallpapers")
    }
}

fn unique_path(dir: &Path, file_name: &str) -> PathBuf {
    let candidate = dir.join(file_name);
    if !candidate.exists() {
        return candidate;
    }
    let stem = Path::new(file_name)
        .file_stem()
        .and_then(OsStr::to_str)
        .unwrap_or("file");
    let ext = Path::new(file_name)
        .extension()
        .and_then(OsStr::to_str)
        .unwrap_or("");
    for n in 1..10_000 {
        let next = if ext.is_empty() {
            dir.join(format!("{stem} ({n})"))
        } else {
            dir.join(format!("{stem} ({n}).{ext}"))
        };
        if !next.exists() {
            return next;
        }
    }
    dir.join(file_name)
}
