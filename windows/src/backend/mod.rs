use std::sync::{Arc, Mutex};

use crate::protocol::{AudioNode, AudioState, CmdErr, PcMediaState, PhoneNotification, ShellAction};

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

    // -- Clipboard --
    fn set_clipboard_text(&self, text: &str) -> Result<(), CmdErr>;

    // -- Share / Browser --
    fn open_url(&self, url: &str) -> Result<(), CmdErr>;

    // -- Notifications (phone -> PC) --
    fn on_phone_notification(&self, notif: PhoneNotification);
    fn on_phone_notification_dismissed(&self, key: &str);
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
            "notifs",
            "share",
            "power",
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
        println!("[stub] clipboard <- ({} bytes)", text.len());
        Ok(())
    }

    fn open_url(&self, url: &str) -> Result<(), CmdErr> {
        if !url.starts_with("http://") && !url.starts_with("https://") {
            return Err(CmdErr::BadArg);
        }
        println!("[stub] open_url({url})");
        Ok(())
    }

    fn on_phone_notification(&self, notif: PhoneNotification) {
        println!("[stub] toast: [{}] {} — {}", notif.app, notif.title, notif.text);
    }

    fn on_phone_notification_dismissed(&self, key: &str) {
        println!("[stub] dismiss toast: {key}");
    }
}
