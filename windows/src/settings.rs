//! The tray, window and protocol all use the same set of permissions.
use std::collections::BTreeSet;
use std::{io, path::Path};

use serde::{Deserialize, Serialize};
use serde_json::Value;

use crate::protocol::{hello_msg, ShellAction, WakeAdapter};
use crate::store;

#[derive(Clone, Copy, Debug, PartialEq, Eq, PartialOrd, Ord, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub enum Feature {
    Notifications,
    Clipboard,
    Sharing,
    Phone,
    Audio,
    Remote,
    Mirror,
    Power,
}

use Feature::*;

impl Feature {
    pub const ALL: [Self; 8] = [
        Notifications,
        Clipboard,
        Sharing,
        Phone,
        Audio,
        Remote,
        Mirror,
        Power,
    ];

    #[cfg(windows)]
    pub fn label(self, pt: bool) -> &'static str {
        let (en, br) = match self {
            Notifications => ("Phone notifications", "Notificações do celular"),
            Clipboard => ("Clipboard sync", "Sincronizar área de transferência"),
            Sharing => ("Files and links", "Arquivos e links"),
            Phone => ("Phone status and media", "Status e mídia do celular"),
            Audio => ("PC audio and media", "Áudio e mídia do PC"),
            Remote => ("Remote control", "Controle remoto"),
            Mirror => ("Screen mirroring", "Espelhamento de tela"),
            Power => ("Power controls", "Controles de energia"),
        };
        if pt {
            br
        } else {
            en
        }
    }

    fn capabilities(self) -> &'static [&'static str] {
        match self {
            Notifications => &["notifs", "live"],
            Clipboard => &["clip", "clipHistory"],
            Sharing => &["share", "fileLane", "fileLaneUdp", "wallpaper"],
            Phone => &["phoneData", "media"],
            Audio => &["audio", "pcMedia"],
            Remote => &["remote", "touchpad", "present"],
            Mirror => &["screen", "screenMirror", "screenWifi"],
            Power => &["power", "wakeRelay", "wakeAck"],
        }
    }
}

#[derive(Clone, Debug, Default, Serialize, PartialEq, Eq)]
pub struct Settings {
    disabled: BTreeSet<Feature>,
}

impl Settings {
    pub fn load(dir: &Path) -> io::Result<Self> {
        let path = dir.join("settings.json");
        if let Some(saved) = store::load(&path, Self::parse)? {
            return Ok(saved);
        }
        // A damaged file must never grant a paired phone more permissions.
        if path.try_exists()? || dir.join("settings.json.bak").try_exists()? {
            return Ok(Self {
                disabled: Feature::ALL.into_iter().collect(),
            });
        }
        Ok(Self::default())
    }

    /// Skips a feature this version doesn't know, saved by a newer one.
    fn parse(data: &[u8]) -> Option<Self> {
        let saved: Value = serde_json::from_slice(data).ok()?;
        let disabled = saved["disabled"].as_array()?;
        if disabled.iter().any(|f| !f.is_string()) {
            return None;
        }
        Some(Self {
            disabled: disabled
                .iter()
                .filter_map(|f| Feature::deserialize(f).ok())
                .collect(),
        })
    }

    pub fn enabled(&self, feature: Feature) -> bool {
        !self.disabled.contains(&feature)
    }

    #[cfg(any(windows, test))]
    pub fn set(&mut self, dir: &Path, feature: Feature, on: bool) -> io::Result<()> {
        if on {
            self.disabled.remove(&feature);
        } else {
            self.disabled.insert(feature);
        }
        store::save(
            &dir.join("settings.json"),
            &serde_json::to_vec_pretty(self)?,
        )
    }

    pub fn allows_command(&self, action: &str) -> bool {
        self.enabled(match action {
            "lock" => Remote,
            "power" => Power,
            "volume" | "mute" | "default" | "pcMedia" => Audio,
            "clip" | "clipPull" | "clipCopyPc" => Clipboard,
            "share" => Sharing,
            _ => return true, // handle_cmd reports unknown_action.
        })
    }

    pub fn hello(&self, name: &str, addrs: &[String], wake: &[WakeAdapter]) -> Value {
        let mut caps = vec!["quiet"];
        for feature in Feature::ALL {
            if self.enabled(feature) {
                caps.extend_from_slice(feature.capabilities());
            }
        }
        let mut actions = Vec::new();
        if self.enabled(Remote) {
            actions.push(ShellAction {
                id: "lock".into(),
                name: "Lock".into(),
                icon: "lock".into(),
                toggle: true,
            });
        }
        let mut targets = Vec::new();
        if self.enabled(Sharing) {
            targets.extend(["browser", "downloads"]);
        }
        if self.enabled(Clipboard) {
            targets.push("clip");
        }
        hello_msg(
            name,
            &caps,
            &actions,
            &targets,
            addrs,
            if self.enabled(Power) { wake } else { &[] },
        )
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::identity::random_hex;
    use std::fs;

    #[test]
    fn damaged_settings_never_keep_the_app_from_starting() {
        let dir = std::env::temp_dir().join(format!("ii-settings-{}", random_hex(6)));
        fs::create_dir_all(&dir).unwrap();
        let path = dir.join("settings.json");

        fs::write(&path, "").unwrap();
        let recovered = Settings::load(&dir).unwrap();
        assert!(Feature::ALL.iter().all(|&f| !recovered.enabled(f)));

        fs::write(&path, r#"{"disabled":["gallery","power"]}"#).unwrap();
        let mut settings = Settings::load(&dir).unwrap();
        assert!(!settings.enabled(Power) && settings.enabled(Mirror));

        // The copy keeps what was turned off when the file is damaged later.
        settings.set(&dir, Mirror, false).unwrap();
        fs::write(&path, [0u8; 64]).unwrap();
        assert_eq!(Settings::load(&dir).unwrap(), settings);
        fs::remove_dir_all(dir).unwrap();
    }
}
