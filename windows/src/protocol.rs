use serde::{Deserialize, Serialize};
use serde_json::{json, Value};

/// Network adapter info sent in `hello.wake` for Wake-on-LAN.
#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct WakeAdapter {
    pub iface: String,
    pub mac: String,
    pub broadcast: String,
    pub wifi: bool,
}

/// An action exposed in `hello.actions` (e.g. `lock`).
#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct ShellAction {
    pub id: String,
    pub name: String,
    pub icon: String,
    pub toggle: bool,
}

/// One output/input device or per-app audio stream (`audio` topic).
#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
pub struct AudioNode {
    /// Stable integer id mapped from WASAPI device/session GUIDs.
    pub id: i32,
    pub name: String,
    /// Linear volume 0.0..=1.0.
    pub vol: f32,
    pub mute: bool,
}

/// Whole snapshot of the PC's audio state (`audio` topic).
#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
pub struct AudioState {
    pub out: i32,
    #[serde(rename = "in")]
    pub input: i32,
    pub outputs: Vec<AudioNode>,
    pub inputs: Vec<AudioNode>,
    pub apps: Vec<AudioNode>,
}

/// Snapshot of the active Windows media session (`pcMedia` topic).
#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct PcMediaState {
    pub id: String,
    pub app: String,
    pub title: String,
    pub artist: String,
    pub album: String,
    pub playing: bool,
    pub position: i64,
    pub length: i64,
    pub rate: f64,
    pub can_play: bool,
    pub can_pause: bool,
    pub can_next: bool,
    pub can_previous: bool,
    pub can_seek: bool,
    pub url: String,
}

/// One clipboard history entry (`clipHistory`).
#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct ClipHistoryItem {
    pub id: String,
    pub text: String,
    pub image: bool,
    pub pinned: bool,
}

/// Notification mirrored from the phone (`notif` / `notifs`).
#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct PhoneNotification {
    pub key: String,
    pub pkg: String,
    pub app: String,
    pub title: String,
    pub text: String,
    pub time: u64,
}

/// Push events emitted by platform watchers or UI actions to all connected clients.
#[derive(Debug, Clone)]
#[allow(dead_code)]
pub enum HostEvent {
    LockChanged(bool),
    AudioChanged(AudioState),
    MediaChanged(Option<PcMediaState>),
    ClipboardText(String),
    ClipboardHistoryChanged,
}

/// Wire error codes returned in `{"t":"err","id":N,"code":"..."}`.
#[derive(Debug, Clone, Copy)]
#[allow(dead_code)]
pub enum CmdErr {
    Disabled,
    UnknownAction,
    Locked,
    BadArg,
    NotFound,
    TooLarge,
    Write,
    Unsupported,
    #[cfg_attr(not(windows), allow(dead_code))]
    Timeout,
}

impl CmdErr {
    pub fn as_str(self) -> &'static str {
        match self {
            CmdErr::Disabled => "disabled",
            CmdErr::UnknownAction => "unknown_action",
            CmdErr::Locked => "locked",
            CmdErr::BadArg => "bad_arg",
            CmdErr::NotFound => "not_found",
            CmdErr::TooLarge => "too_large",
            CmdErr::Write => "write",
            CmdErr::Unsupported => "unsupported",
            CmdErr::Timeout => "timeout",
        }
    }
}

pub fn hello_msg(
    name: &str,
    caps: &[&str],
    actions: &[ShellAction],
    share_targets: &[&str],
    lan_addrs: &[String],
    wake: &[WakeAdapter],
) -> Value {
    let routes: Vec<Value> = lan_addrs
        .iter()
        .map(|addr| json!({ "kind": "lan", "addr": addr }))
        .collect();
    json!({
        "t": "hello",
        "v": 1,
        "name": name,
        "os": "windows",
        "host": "ii-windows",
        "caps": caps,
        "actions": actions,
        "shareTargets": share_targets,
        "routes": routes,
        "wake": wake,
    })
}

pub fn state_msg(locked: bool) -> Value {
    let on: Vec<&str> = if locked { vec!["lock"] } else { vec![] };
    json!({ "t": "state", "on": on })
}

pub fn audio_msg(state: &AudioState) -> Value {
    json!({
        "t": "audio",
        "out": state.out,
        "in": state.input,
        "outputs": state.outputs,
        "inputs": state.inputs,
        "apps": state.apps,
        "ee": Value::Null,
    })
}

pub fn pc_media_msg(media: Option<&PcMediaState>) -> Value {
    match media {
        Some(m) => json!({
            "t": "pcMedia",
            "on": true,
            "id": m.id,
            "app": m.app,
            "title": m.title,
            "artist": m.artist,
            "album": m.album,
            "playing": m.playing,
            "position": m.position,
            "length": m.length,
            "rate": m.rate,
            "canPlay": m.can_play,
            "canPause": m.can_pause,
            "canNext": m.can_next,
            "canPrevious": m.can_previous,
            "canSeek": m.can_seek,
            "art": "",
            "track": "",
            "url": m.url,
            "queue": false,
        }),
        None => json!({ "t": "pcMedia", "on": false }),
    }
}

pub fn clip_text_msg(text: &str) -> Value {
    json!({ "t": "clip", "text": text })
}

pub fn clip_history_msg(offset: usize, total: usize, list: &[ClipHistoryItem]) -> Value {
    json!({
        "t": "clipHistory",
        "offset": offset,
        "total": total,
        "list": list,
    })
}

pub fn clip_history_changed_msg() -> Value {
    json!({ "t": "clipHistoryChanged" })
}

pub fn ok_msg(id: i64) -> Value {
    json!({ "t": "ok", "id": id })
}

pub fn err_msg(id: i64, err: CmdErr) -> Value {
    json!({ "t": "err", "id": id, "code": err.as_str() })
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn hello_carries_windows_metadata_and_share_targets() {
        let msg = hello_msg(
            "Win11-PC",
            &[
                "remote",
                "audio",
                "pcMedia",
                "clip",
                "clipHistory",
                "notifs",
                "share",
            ],
            &[ShellAction {
                id: "lock".into(),
                name: "Lock".into(),
                icon: "lock".into(),
                toggle: true,
            }],
            &["browser", "downloads", "clip"],
            &["192.168.1.50".into()],
            &[],
        );
        assert_eq!(msg["os"], "windows");
        assert_eq!(msg["host"], "ii-windows");
        assert_eq!(msg["v"], 1);
        assert_eq!(msg["shareTargets"].as_array().unwrap().len(), 3);
    }

    #[test]
    fn clip_history_envelope_matches_protocol() {
        let items = vec![ClipHistoryItem {
            id: "1".into(),
            text: "hello".into(),
            image: false,
            pinned: true,
        }];
        let msg = clip_history_msg(0, 1, &items);
        assert_eq!(msg["t"], "clipHistory");
        assert_eq!(msg["total"], 1);
        assert_eq!(msg["list"][0]["pinned"], true);
    }
}
