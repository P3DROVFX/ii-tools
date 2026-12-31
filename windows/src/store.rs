//! Small state files that survive a crash or a bad write: every save reaches the
//! disk before it replaces the old file, and a second copy covers a damaged one.
use std::fs::{self, File};
use std::io::{self, Write};
use std::path::{Path, PathBuf};

fn sibling(path: &Path, suffix: &str) -> PathBuf {
    let mut name = path.file_name().unwrap_or_default().to_os_string();
    name.push(suffix);
    path.with_file_name(name)
}

/// Replaces `path` in one step, once the new content is on the disk.
pub fn replace(path: &Path, data: &[u8]) -> io::Result<()> {
    let tmp = sibling(path, ".tmp");
    let mut file = File::create(&tmp)?;
    file.write_all(data)?;
    file.sync_all()?;
    drop(file);
    fs::rename(tmp, path)
}

pub fn save(path: &Path, data: &[u8]) -> io::Result<()> {
    replace(path, data)?;
    let backup = sibling(path, ".bak");
    if replace(&backup, data).is_err() {
        // An older copy could bring back a phone that was unpaired since.
        let _ = fs::remove_file(backup);
    }
    Ok(())
}

/// The value in `path`, or in its copy when `path` is missing or `parse` refuses it.
/// `None` when neither has one. Other read errors, such as no access, are returned.
pub fn load<T>(path: &Path, parse: impl Fn(&[u8]) -> Option<T>) -> io::Result<Option<T>> {
    for file in [path.to_path_buf(), sibling(path, ".bak")] {
        match fs::read(&file) {
            Ok(data) => {
                if let Some(value) = parse(&data) {
                    return Ok(Some(value));
                }
                eprintln!("[state] {} is damaged", file.display());
            }
            Err(e) if e.kind() == io::ErrorKind::NotFound => {}
            Err(e) => return Err(e),
        }
    }
    Ok(None)
}

/// Keeps a file that could not be used as `<name>.bad`, and drops its copy.
pub fn set_aside(path: &Path) {
    let _ = fs::rename(path, sibling(path, ".bad"));
    let _ = fs::remove_file(sibling(path, ".bak"));
}
