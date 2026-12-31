use std::path::Path;
use std::sync::Arc;

use tokio::sync::broadcast;

use crate::protocol::{
    AudioState, ClipHistoryItem, CmdErr, HostEvent, PcMediaState, PhoneNotification,
};
use crate::screen::{FrameSource, MonitorInfo};

#[cfg(windows)]
pub mod windows;

/// Platform abstraction implemented by `WindowsBackend` on Windows 11 and `StubBackend`
/// on Linux/macOS during cross-platform development and protocol testing.
pub trait PlatformBackend: Send + Sync {
    /// Starts platform event watchers (clipboard, WTS lock, WASAPI, GSMTC) pushing into `tx`.
    fn start_watchers(&self, _tx: broadcast::Sender<HostEvent>) {}

    fn set_watchers(
        &self,
        _settings: &crate::settings::Settings,
        _connected: bool,
        _foreground: bool,
    ) {
    }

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
    /// What is on the clipboard now, unless it is locked away or marked as private.
    fn clipboard_text(&self) -> Option<String> {
        None
    }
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
    fn on_phone_notification(&self, tag: String, notif: &PhoneNotification);
    fn on_phone_notification_dismissed(&self, key: &str);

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
    fn frame_source(&self, width: usize, height: usize) -> Result<Box<dyn FrameSource>, String>;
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

#[cfg(any(test, not(windows)))]
pub use stub::StubBackend;

#[cfg(any(test, not(windows)))]
mod stub;
