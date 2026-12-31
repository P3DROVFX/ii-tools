//! The tray, window and protocol all use the same set of permissions.
use std::collections::BTreeSet;
use std::{fs, io, path::Path};

use serde::{Deserialize, Serialize};
use serde_json::Value;

use crate::protocol::{hello_msg, ShellAction, WakeAdapter};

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

#[derive(Clone, Debug, Default, Serialize, Deserialize, PartialEq, Eq)]
pub struct Settings {
    disabled: BTreeSet<Feature>,
}

impl Settings {
    pub fn load(dir: &Path) -> io::Result<Self> {
        match fs::read(dir.join("settings.json")) {
            Ok(data) => Ok(serde_json::from_slice(&data)?),
            Err(e) if e.kind() == io::ErrorKind::NotFound => Ok(Self::default()),
            Err(e) => Err(e),
        }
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
        let tmp = dir.join("settings.json.tmp");
        fs::write(&tmp, serde_json::to_vec_pretty(self)?)?;
        fs::rename(tmp, dir.join("settings.json"))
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
