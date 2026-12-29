use std::path::Path;
use std::sync::{Arc, Mutex};

use serde_json::Value;
use tokio::sync::broadcast;

use crate::protocol::{
    AudioNode, AudioState, ClipHistoryItem, CmdErr, HostEvent, PcMediaState, PhoneNotification,
    ShellAction,
};
use crate::screen::MonitorInfo;

#[cfg(windows)]
pub mod windows;

/// Platform abstraction implemented by `WindowsBackend` on Windows 11 and `StubBackend`
/// on Linux/macOS during cross-platform development and protocol testing.
pub trait PlatformBackend: Send + Sync {
    /// Capabilities announced in `hello.caps`.
    fn capabilities(&self) -> &'static [&'static str];

    /// Toggle/one-shot actions announced in `hello.actions` (e.g. `lock`).
    fn actions(&self) -> Vec<ShellAction>;

    /// Explicit `hello.shareTargets` supported by this host.
    fn share_targets(&self) -> &'static [&'static str];

    /// Starts platform event watchers (clipboard, WTS lock, WASAPI, GSMTC) pushing into `tx`.
    fn start_watchers(&self, _tx: broadcast::Sender<HostEvent>) {}

    // -- System / Lock / Power --
    fn is_locked(&self) -> bool;
    fn lock_screen(&self) -> Result<(), CmdErr>;
    fn power_off(&self) -> Result<(), CmdErr>;
    fn reboot(&self) -> Result<(), CmdErr>;

    // -- Audio (WASAPI / Core Audio) --
    fn audio_state(&self) -> Option<AudioState>;
    fn set_volume(&self, id: i32, vol: f32) -> Result<(), CmdErr>;
    fn set_mute(&self, id: i32, mute: bool) -> Result<(), CmdErr>;
    fn set_default_audio_device(&self, id: i32) -> Result<(), CmdErr>;

    // -- Media (GSMTC) --
    fn media_state(&self) -> Option<PcMediaState>;
    fn media_command(&self, op: &str, value: Option<i64>) -> Result<(), CmdErr>;

    // -- Clipboard & History --
    fn set_clipboard_text(&self, text: &str) -> Result<(), CmdErr>;
    fn clipboard_history(&self, _offset: usize, _limit: usize) -> (usize, Vec<ClipHistoryItem>) {
        (0, Vec::new())
    }
    fn clipboard_history_item(&self, _id: &str) -> Option<String> {
        None
    }

    // -- Share / Files / Wallpaper --
    fn open_url(&self, url: &str) -> Result<(), CmdErr>;
    fn on_file_received(
        &self,
        purpose: &str,
        target: &str,
        name: &str,
        path: &Path,
    ) -> Result<(), CmdErr>;

    // -- Notifications & Live Updates (phone -> PC) --
    fn on_phone_notification(&self, notif: PhoneNotification);
    fn on_phone_notification_dismissed(&self, key: &str);
    fn on_live_update(&self, _payload: &Value) {}
    fn on_live_gone(&self, _id: &str) {}

    // -- Touchpad, Keyboard & Presenter --
    fn pad_move(&self, _dx: f32, _dy: f32) {}
    fn pad_scroll(&self, _dx: f32, _dy: f32) {}
    fn pad_button(&self, _btn: &str, _down: bool) {}
    fn kbd_text(&self, _text: &str) {}
    fn kbd_key(&self, _key: &str, _mods: &[String]) {}

    // -- Screen Mirror --
    fn monitors(&self) -> Vec<MonitorInfo> {
        vec![MonitorInfo {
            name: "DISPLAY1".into(),
            w: 1920,
            h: 1080,
            focused: true,
        }]
    }
    fn screen_touch(&self, _x_norm: f32, _y_norm: f32, _down: bool) {}
}

pub fn create_default_backend() -> Arc<dyn PlatformBackend> {
    #[cfg(windows)]
    {
        Arc::new(windows::WindowsBackend::new())
    }
    #[cfg(not(windows))]
    {
        Arc::new(StubBackend::new())
    }
}

/// In-memory stub backend for testing the `iilink/1` Windows host profile on Linux.
pub struct StubBackend {
    locked: Mutex<bool>,
    audio: Mutex<AudioState>,
    media: Mutex<PcMediaState>,
    clips: Mutex<Vec<ClipHistoryItem>>,
}

impl StubBackend {
    pub fn new() -> Self {
        Self {
            locked: Mutex::new(false),
            audio: Mutex::new(AudioState {
                out: 1,
                input: 10,
                outputs: vec![AudioNode {
                    id: 1,
                    name: "Speakers (Realtek High Definition Audio)".into(),
                    vol: 0.65,
                    mute: false,
                }],
                inputs: vec![AudioNode {
                    id: 10,
                    name: "Microphone (USB Audio)".into(),
                    vol: 0.85,
                    mute: false,
                }],
                apps: vec![AudioNode {
                    id: 100,
                    name: "Spotify".into(),
                    vol: 0.80,
                    mute: false,
                }],
            }),
            media: Mutex::new(PcMediaState {
                id: "stub-gsmtc".into(),
                app: "Spotify".into(),
                title: "Windows 11 Stub Track".into(),
                artist: "ii tools".into(),
                album: "Multiplatform".into(),
                playing: true,
                position: 42_000,
                length: 210_000,
                rate: 1.0,
                can_play: true,
                can_pause: true,
                can_next: true,
                can_previous: true,
                can_seek: true,
                url: String::new(),
            }),
            clips: Mutex::new(vec![ClipHistoryItem {
                id: "1".into(),
                text: "Hello from Windows 11 clipboard".into(),
                image: false,
                pinned: false,
            }]),
        }
    }
}

impl PlatformBackend for StubBackend {
    fn capabilities(&self) -> &'static [&'static str] {
        &[
            "remote",
            "audio",
            "pcMedia",
            "clip",
            "clipHistory",
            "notifs",
            "share",
            "fileLane",
            "touchpad",
            "present",
            "screen",
            "screenMirror",
            "screenWifi",
            "wallpaper",
            "power",
            "quiet",
            "wakeRelay",
            "wakeAck",
        ]
    }

    fn actions(&self) -> Vec<ShellAction> {
        vec![ShellAction {
            id: "lock".into(),
            name: "Lock".into(),
            icon: "lock".into(),
            toggle: true,
        }]
    }

    fn share_targets(&self) -> &'static [&'static str] {
        &["browser", "downloads", "clip"]
    }

    fn is_locked(&self) -> bool {
        *self.locked.lock().unwrap()
    }

    fn lock_screen(&self) -> Result<(), CmdErr> {
        let mut locked = self.locked.lock().unwrap();
        if *locked {
            return Err(CmdErr::Locked);
        }
        *locked = true;
        println!("[stub] LockWorkStation()");
        Ok(())
    }

    fn power_off(&self) -> Result<(), CmdErr> {
        println!("[stub] power_off()");
        Ok(())
    }

    fn reboot(&self) -> Result<(), CmdErr> {
        println!("[stub] reboot()");
        Ok(())
    }

    fn audio_state(&self) -> Option<AudioState> {
        Some(self.audio.lock().unwrap().clone())
    }

    fn set_volume(&self, id: i32, vol: f32) -> Result<(), CmdErr> {
        let a = &mut *self.audio.lock().unwrap();
        for node in a.outputs.iter_mut().chain(a.inputs.iter_mut()).chain(a.apps.iter_mut()) {
            if node.id == id {
                node.vol = vol;
                return Ok(());
            }
        }
        Err(CmdErr::NotFound)
    }

    fn set_mute(&self, id: i32, mute: bool) -> Result<(), CmdErr> {
        let a = &mut *self.audio.lock().unwrap();
        for node in a.outputs.iter_mut().chain(a.inputs.iter_mut()).chain(a.apps.iter_mut()) {
            if node.id == id {
                node.mute = mute;
                return Ok(());
            }
        }
        Err(CmdErr::NotFound)
    }

    fn set_default_audio_device(&self, id: i32) -> Result<(), CmdErr> {
        let mut a = self.audio.lock().unwrap();
        if a.outputs.iter().any(|n| n.id == id) {
            a.out = id;
            return Ok(());
        }
        if a.inputs.iter().any(|n| n.id == id) {
            a.input = id;
            return Ok(());
        }
        Err(CmdErr::NotFound)
    }

    fn media_state(&self) -> Option<PcMediaState> {
        Some(self.media.lock().unwrap().clone())
    }

    fn media_command(&self, op: &str, value: Option<i64>) -> Result<(), CmdErr> {
        let mut m = self.media.lock().unwrap();
        match op {
            "play" => m.playing = true,
            "pause" => m.playing = false,
            "toggle" => m.playing = !m.playing,
            "seek" => {
                if let Some(pos) = value {
                    m.position = pos.clamp(0, m.length);
                }
            }
            "next" | "previous" => m.position = 0,
            _ => return Err(CmdErr::Unsupported),
        }
        Ok(())
    }

    fn set_clipboard_text(&self, text: &str) -> Result<(), CmdErr> {
        let mut list = self.clips.lock().unwrap();
        let next_id = (list.len() + 1).to_string();
        list.insert(
            0,
            ClipHistoryItem {
                id: next_id,
                text: text.chars().take(200).collect(),
                image: false,
                pinned: false,
            },
        );
        list.truncate(50);
        println!("[stub] clipboard <- ({} bytes)", text.len());
        Ok(())
    }

    fn clipboard_history(&self, offset: usize, limit: usize) -> (usize, Vec<ClipHistoryItem>) {
        let list = self.clips.lock().unwrap();
        let total = list.len();
        let slice = list.iter().skip(offset).take(limit).cloned().collect();
        (total, slice)
    }

    fn clipboard_history_item(&self, id: &str) -> Option<String> {
        self.clips
            .lock()
            .unwrap()
            .iter()
            .find(|c| c.id == id)
            .map(|c| c.text.clone())
    }

    fn open_url(&self, url: &str) -> Result<(), CmdErr> {
        if !url.starts_with("http://") && !url.starts_with("https://") {
            return Err(CmdErr::BadArg);
        }
        println!("[stub] open_url({url})");
        Ok(())
    }

    fn on_file_received(
        &self,
        purpose: &str,
        target: &str,
        name: &str,
        path: &Path,
    ) -> Result<(), CmdErr> {
        println!(
            "[stub] file received: purpose={purpose} target={target} name={name} path={}",
            path.display()
        );
        let _ = std::fs::remove_file(path);
        Ok(())
    }

    fn on_phone_notification(&self, notif: PhoneNotification) {
        println!("[stub] toast: [{}] {} — {}", notif.app, notif.title, notif.text);
    }

    fn on_phone_notification_dismissed(&self, key: &str) {
        println!("[stub] dismiss toast: {key}");
    }

    fn on_live_update(&self, payload: &Value) {
        let app = payload.get("app").and_then(Value::as_str).unwrap_or("App");
        let title = payload.get("title").and_then(Value::as_str).unwrap_or("");
        println!("[stub] live update: [{app}] {title}");
    }

    fn on_live_gone(&self, id: &str) {
        println!("[stub] live update gone: {id}");
    }
}
