//! Tells when GitHub has a newer Windows release. Nothing is downloaded or installed:
//! the notice opens the release's page.
#![cfg_attr(not(windows), allow(dead_code))]

use std::fs;
use std::path::{Path, PathBuf};
use std::sync::Mutex;
use std::time::Duration;

use serde::{Deserialize, Serialize};

pub const LATEST: &str = "https://api.github.com/repos/P3DROVFX/ii-tools/releases/latest";
/// The same pace as the Android app's.
const INTERVAL: Duration = Duration::from_secs(12 * 60 * 60);

pub type Version = [u32; 3];

fn version(text: &str) -> Option<Version> {
    let mut parts = text.split('.').map(|n| n.parse().ok());
    let version = [parts.next()??, parts.next()??, parts.next()??];
    parts.next().is_none().then_some(version)
}

fn name([major, minor, patch]: Version) -> String {
    format!("{major}.{minor}.{patch}")
}

/// The page of the release `LATEST` describes: nothing in the answer is ever opened.
pub const PAGE: &str = "https://github.com/P3DROVFX/ii-tools/releases/latest";

/// The Windows version in a release, from its installer's name: the tag is the phone app's.
fn released(answer: &str) -> Option<Version> {
    #[derive(Deserialize)]
    struct Release {
        #[serde(default)]
        draft: bool,
        #[serde(default)]
        prerelease: bool,
        assets: Vec<Asset>,
    }
    #[derive(Deserialize)]
    struct Asset {
        name: String,
    }
    let release: Release = serde_json::from_str(answer).ok()?;
    if release.draft || release.prerelease {
        return None;
    }
    release.assets.iter().find_map(|asset| {
        let name = asset.name.strip_prefix("ii-tools-windows-")?;
        version(name.strip_suffix("-x64-setup.exe")?)
    })
}

#[derive(Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase", default)]
struct Saved {
    auto: bool,
    checked_at: u64,
    latest: Option<Version>,
    notified: Option<Version>,
}

impl Default for Saved {
    fn default() -> Self {
        Self {
            auto: true,
            checked_at: 0,
            latest: None,
            notified: None,
        }
    }
}

pub struct Updates {
    path: PathBuf,
    current: Version,
    saved: Mutex<Saved>,
}

impl Updates {
    pub fn load(dir: &Path, current: &str) -> Self {
        let path = dir.join("updates.json");
        let saved = fs::read(&path)
            .ok()
            .and_then(|data| serde_json::from_slice(&data).ok())
            .unwrap_or_default();
        Self {
            path,
            current: version(current).unwrap_or_default(),
            saved: Mutex::new(saved),
        }
    }

    fn change(&self, change: impl FnOnce(&mut Saved)) -> std::io::Result<()> {
        let mut saved = self.saved.lock().unwrap();
        let mut next = saved.clone();
        change(&mut next);
        fs::write(&self.path, serde_json::to_vec_pretty(&next)?)?;
        *saved = next;
        Ok(())
    }

    /// Like `change`, but a file that can't be written only means asking or telling again after
    /// a restart.
    fn note(&self, change: impl FnOnce(&mut Saved)) {
        let mut saved = self.saved.lock().unwrap();
        change(&mut saved);
        if let Ok(data) = serde_json::to_vec_pretty(&*saved) {
            let _ = fs::write(&self.path, data);
        }
    }

    pub fn auto(&self) -> bool {
        self.saved.lock().unwrap().auto
    }

    pub fn set_auto(&self, on: bool) -> std::io::Result<()> {
        self.change(|saved| saved.auto = on)
    }

    pub fn due(&self, now: u64) -> bool {
        let saved = self.saved.lock().unwrap();
        // A clock that went back must not stop the checks.
        saved.auto && now.abs_diff(saved.checked_at) >= INTERVAL.as_millis() as u64
    }

    /// The newer version, while there is one.
    pub fn available(&self) -> Option<String> {
        let saved = self.saved.lock().unwrap();
        saved.latest.filter(|v| *v > self.current).map(name)
    }

    /// Takes GitHub's answer. Returns a newer version until [`told`](Self::told) about it.
    pub fn answered(&self, answer: &str, now: u64) -> Option<String> {
        let latest = released(answer);
        self.note(|saved| {
            saved.checked_at = now;
            saved.latest = latest;
        });
        let notified = self.saved.lock().unwrap().notified;
        latest
            .filter(|v| *v > self.current && notified != Some(*v))
            .map(name)
    }

    /// Windows showed the notice for `version`.
    pub fn told(&self, version_shown: &str) {
        self.note(|saved| saved.notified = version(version_shown));
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use serde_json::json;

    fn release(tag: &str, asset: &str) -> String {
        json!({"tag_name":tag,"draft":false,"prerelease":false,"html_url":"https://example.com",
            "assets":[{"name":"ii-tools.apk"},{"name":asset}]})
        .to_string()
    }

    #[test]
    fn a_newer_windows_release_is_told_once() {
        let dir =
            std::env::temp_dir().join(format!("ii-update-{}", crate::identity::random_hex(6)));
        fs::create_dir_all(&dir).unwrap();
        let day = 24 * 60 * 60 * 1000;
        let updates = Updates::load(&dir, "1.9.2");
        assert!(updates.due(day));

        let newer = release("v2.3.0", "ii-tools-windows-1.10.0-x64-setup.exe");
        assert_eq!(updates.answered(&newer, day).as_deref(), Some("1.10.0"));
        // Windows didn't show it, so the next check brings it again.
        assert_eq!(updates.answered(&newer, day).as_deref(), Some("1.10.0"));
        updates.told("1.10.0");
        assert_eq!(updates.answered(&newer, day), None);
        assert!(!updates.due(day + 1) && updates.due(2 * day) && updates.due(0));

        // The note and the notice in the window outlive a restart, until the update.
        let updates = Updates::load(&dir, "1.9.2");
        assert_eq!(updates.available().as_deref(), Some("1.10.0"));
        assert_eq!(updates.answered(&newer, 2 * day), None);
        assert_eq!(Updates::load(&dir, "1.10.0").available(), None);

        updates.set_auto(false).unwrap();
        assert!(!Updates::load(&dir, "1.9.2").due(9 * day));
        fs::remove_dir_all(dir).unwrap();
    }

    #[test]
    fn other_answers_are_no_update() {
        let setup = "ii-tools-windows-2.0.0-x64-setup.exe";
        // The phone app's tag has a number of its own.
        assert_eq!(released(&release("v1.8.0", setup)), Some([2, 0, 0]));
        for answer in [
            release("v2.0.0", "ii-tools-wear.apk"),
            release("v2.0.0", "ii-tools-windows-2.0.0-x64.zip"),
            release("v2.0.0", "ii-tools-windows-2.0.0-beta-x64-setup.exe"),
            release("v2.0.0", "ii-tools-windows-2.0-x64-setup.exe"),
            release("v2.0.0", setup).replace("\"prerelease\":false", "\"prerelease\":true"),
            "{}".into(),
            "<html>".into(),
        ] {
            assert_eq!(released(&answer), None, "{answer}");
        }
    }
}
