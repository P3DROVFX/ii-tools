//! Phase 1: Share targets (`browser`, `downloads`) and Wallpaper (`SPI_SETDESKWALLPAPER`).

use std::ffi::{OsStr, OsString};
use std::fs;
use std::os::windows::ffi::{OsStrExt, OsStringExt};
use std::path::{Path, PathBuf};

use windows::core::{w, HSTRING, PCWSTR};
use windows::Win32::Foundation::{ERROR_ALREADY_EXISTS, ERROR_FILE_EXISTS};
use windows::Win32::Storage::FileSystem::MoveFileW;
use windows::Win32::System::Com::CoTaskMemFree;
use windows::Win32::UI::Shell::{
    FOLDERID_Downloads, SHGetKnownFolderPath, ShellExecuteW, KF_FLAG_DEFAULT,
};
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
        let safe_name = safe_file_name(name);
        let downloads = downloads_dir();
        fs::create_dir_all(&downloads).map_err(|_| CmdErr::Write)?;
        move_unique(part_path, &downloads, &safe_name)?;
        Ok(())
    }

    pub fn set_wallpaper(&self, name: &str, part_path: &Path) -> Result<(), CmdErr> {
        let safe_name = safe_file_name(name);
        let wall_dir = wallpapers_dir();
        fs::create_dir_all(&wall_dir).map_err(|_| CmdErr::Write)?;
        let dest = move_unique(part_path, &wall_dir, &format!("phone-{safe_name}"))?;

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

/// The folder Windows calls Downloads, also after it moved to another disk or to OneDrive.
fn downloads_dir() -> PathBuf {
    let known = unsafe { SHGetKnownFolderPath(&FOLDERID_Downloads, KF_FLAG_DEFAULT, None) };
    if let Ok(path) = known {
        let dir = PathBuf::from(OsString::from_wide(unsafe { path.as_wide() }));
        unsafe { CoTaskMemFree(Some(path.0.cast())) };
        return dir;
    }
    if let Ok(profile) = std::env::var("USERPROFILE") {
        PathBuf::from(profile).join("Downloads")
    } else {
        PathBuf::from("Downloads")
    }
}

/// `name` as Windows can keep it: Android also allows `: ? * " < > |` in a file's name,
/// and Windows reads a colon as a drive or a hidden stream.
fn safe_file_name(name: &str) -> String {
    let last = name.rsplit(['/', '\\']).next().unwrap_or_default();
    let mut name: String = last
        .chars()
        .map(|c| match c {
            '<' | '>' | ':' | '"' | '|' | '?' | '*' => '_',
            c if c.is_control() => '_',
            c => c,
        })
        .collect();
    // A name has room for 255 units, and `move_unique` may add a number.
    while name.encode_utf16().count() > 240 {
        let dot = name.rfind('.').filter(|&dot| name.len() - dot <= 20);
        let end = dot.unwrap_or(name.len());
        let Some((cut, _)) = name[..end].char_indices().next_back() else {
            break;
        };
        name.replace_range(cut..end, "");
    }
    let name = name.trim_end_matches(['.', ' ']);
    let stem = name.split('.').next().unwrap_or_default().trim_end();
    let device = ["CON", "PRN", "AUX", "NUL"]
        .iter()
        .any(|d| stem.eq_ignore_ascii_case(d))
        || ["COM", "LPT"].iter().any(|d| {
            stem.get(..3).is_some_and(|s| s.eq_ignore_ascii_case(d))
                && matches!(stem.as_bytes()[3..], [b'1'..=b'9'])
        });
    match name {
        "" => "file".into(),
        name if device => format!("_{name}"),
        name => name.into(),
    }
}

fn wallpapers_dir() -> PathBuf {
    if let Ok(local) = std::env::var("LOCALAPPDATA") {
        PathBuf::from(local).join("ii-tools").join("wallpapers")
    } else {
        PathBuf::from("wallpapers")
    }
}

// MoveFileW refuses an existing destination, including when two phones finish
// at the same time. A separate existence check would race the other transfer.
fn move_unique(part: &Path, dir: &Path, file_name: &str) -> Result<PathBuf, CmdErr> {
    let source = HSTRING::from(part);
    let dest_dir = fs::canonicalize(dir).map_err(|_| CmdErr::Write)?;
    let stem = Path::new(file_name)
        .file_stem()
        .and_then(OsStr::to_str)
        .unwrap_or("file");
    let ext = Path::new(file_name)
        .extension()
        .and_then(OsStr::to_str)
        .unwrap_or("");
    for n in 0..10_000 {
        let name = if n == 0 {
            file_name.to_owned()
        } else if ext.is_empty() {
            format!("{stem} ({n})")
        } else {
            format!("{stem} ({n}).{ext}")
        };
        let dest = HSTRING::from(dest_dir.join(&name).as_path());
        match unsafe { MoveFileW(&source, &dest) } {
            Ok(()) => return Ok(dir.join(name)),
            Err(e)
                if e.code() == ERROR_ALREADY_EXISTS.to_hresult()
                    || e.code() == ERROR_FILE_EXISTS.to_hresult() =>
            {
                continue
            }
            Err(_) => return Err(CmdErr::Write),
        }
    }
    Err(CmdErr::Write)
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn names_from_android_fit_windows() {
        for (name, kept) in [
            ("photo.jpg", "photo.jpg"),
            ("Aula 10:30?.pdf", "Aula 10_30_.pdf"),
            ("C:\\Windows\\a.txt", "a.txt"),
            ("../../a.txt", "a.txt"),
            ("..", "file"),
            ("", "file"),
            ("notes. ", "notes"),
            ("nul.txt", "_nul.txt"),
            ("COM1", "_COM1"),
            ("COMO.txt", "COMO.txt"),
            ("ação 🎉.txt", "ação 🎉.txt"),
        ] {
            assert_eq!(safe_file_name(name), kept);
        }
        let long = safe_file_name(&format!("{}.jpeg", "é".repeat(300)));
        assert_eq!(long.encode_utf16().count(), 240);
        assert!(long.ends_with(".jpeg"));
    }

    #[test]
    fn a_file_lands_with_its_name_changed_and_never_replaces_another() {
        let dir = std::env::temp_dir().join(format!("ii-share-{}", std::process::id()));
        fs::create_dir_all(&dir).unwrap();
        let name = safe_file_name("a:b*.txt");
        let part = dir.join("upload.part");
        for contents in ["1", "2"] {
            fs::write(&part, contents).unwrap();
            move_unique(&part, &dir, &name).unwrap();
        }
        assert_eq!(fs::read_to_string(dir.join("a_b_.txt")).unwrap(), "1");
        assert_eq!(fs::read_to_string(dir.join("a_b_ (1).txt")).unwrap(), "2");
        fs::remove_dir_all(dir).unwrap();
        assert!(downloads_dir().is_absolute());
    }
}
