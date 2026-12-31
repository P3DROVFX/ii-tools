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

/// The release's page, from its number alone: nothing in the answer is ever opened.
pub fn page(version: &str) -> String {
    format!("https://github.com/P3DROVFX/ii-tools/releases/tag/v{version}")
}

/// The version of a release that has a Windows installer.
fn released(answer: &str) -> Option<Version> {
    #[derive(Deserialize)]
    struct Release {
        tag_name: String,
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
    let version = version(release.tag_name.strip_prefix('v')?)?;
    let setup = format!("ii-tools-windows-{}-x64-setup.exe", name(version));
    (!release.draft && !release.prerelease && release.assets.iter().any(|a| a.name == setup))
        .then_some(version)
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

    /// Takes GitHub's answer. Returns a newer version the first time it shows up.
    pub fn answered(&self, answer: &str, now: u64) -> Option<String> {
        let latest = released(answer);
        let mut news = None;
        let result = self.change(|saved| {
            saved.checked_at = now;
            saved.latest = latest;
            news = latest.filter(|v| *v > self.current && saved.notified != Some(*v));
            if news.is_some() {
                saved.notified = news;
            }
        });
        // Without the note in the file, every check would show the notice again.
        result.ok().and(news).map(name)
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

        let newer = release("v1.10.0", "ii-tools-windows-1.10.0-x64-setup.exe");
        assert_eq!(updates.answered(&newer, day).as_deref(), Some("1.10.0"));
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
        assert_eq!(released(&release("v2.0.0", setup)), Some([2, 0, 0]));
        for answer in [
            release("v2.0.0", "ii-tools-wear.apk"),
            release("v2.0.0-beta", setup),
            release("2.0.0/../../x", setup),
            release("v2.0", setup),
            release("v2.0.0", setup).replace("\"prerelease\":false", "\"prerelease\":true"),
            "{}".into(),
            "<html>".into(),
        ] {
            assert_eq!(released(&answer), None, "{answer}");
        }
    }
}
