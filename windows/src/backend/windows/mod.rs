//! Native Windows 11 backend (`cfg(windows)`).
//!
//! Each submodule maps one `iilink/1` domain to its native Win32/WinRT API.

pub mod audio;
pub mod clipboard;
pub mod input;
pub mod media;
pub mod notifications;
pub mod screen;
pub mod share;
pub mod system;

use std::path::Path;

use tokio::sync::broadcast;

use crate::backend::PlatformBackend;
use crate::protocol::{
    AudioState, ClipHistoryItem, CmdErr, HostEvent, PcMediaState, PhoneNotification, ShellAction,
};
use crate::screen::MonitorInfo;

pub struct WindowsBackend {
    system: system::SystemController,
    audio: audio::AudioController,
    media: media::MediaController,
    clipboard: clipboard::ClipboardController,
    notifications: notifications::NotificationController,
    share: share::ShareController,
    input: input::InputController,
    screen: screen::ScreenController,
}

impl WindowsBackend {
    pub fn new() -> Self {
        Self {
            system: system::SystemController::new(),
            audio: audio::AudioController::new(),
            media: media::MediaController::new(),
            clipboard: clipboard::ClipboardController::new(),
            notifications: notifications::NotificationController::new(),
            share: share::ShareController::new(),
            input: input::InputController::new(),
            screen: screen::ScreenController::new(),
        }
    }
}

impl PlatformBackend for WindowsBackend {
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

    fn start_watchers(&self, tx: broadcast::Sender<HostEvent>) {
        self.system.start_watcher(tx.clone());
        self.clipboard.start_watcher(tx.clone());
        self.audio.start_watcher(tx.clone());
        self.media.start_watcher(tx);
    }

    fn is_locked(&self) -> bool {
        self.system.is_locked()
    }

    fn lock_screen(&self) -> Result<(), CmdErr> {
        self.system.lock_screen()
    }

    fn power_off(&self) -> Result<(), CmdErr> {
        self.system.power_off()
    }

    fn reboot(&self) -> Result<(), CmdErr> {
        self.system.reboot()
    }

    fn audio_state(&self) -> Option<AudioState> {
        self.audio.snapshot()
    }

    fn set_volume(&self, id: i32, vol: f32) -> Result<(), CmdErr> {
        self.audio.set_volume(id, vol)
    }

    fn set_mute(&self, id: i32, mute: bool) -> Result<(), CmdErr> {
        self.audio.set_mute(id, mute)
    }

    fn set_default_audio_device(&self, id: i32) -> Result<(), CmdErr> {
        self.audio.set_default_device(id)
    }

    fn media_state(&self) -> Option<PcMediaState> {
        self.media.snapshot()
    }

    fn media_command(&self, op: &str, value: Option<i64>) -> Result<(), CmdErr> {
        self.media.command(op, value)
    }

    fn set_clipboard_text(&self, text: &str) -> Result<(), CmdErr> {
        self.clipboard.set_text(text)
    }

    fn clipboard_history(&self, offset: usize, limit: usize) -> (usize, Vec<ClipHistoryItem>) {
        self.clipboard.history(offset, limit)
    }

    fn clipboard_history_item(&self, id: &str) -> Option<String> {
        self.clipboard.history_item(id)
    }

    fn open_url(&self, url: &str) -> Result<(), CmdErr> {
        self.share.open_url(url)
    }

    fn on_file_received(
        &self,
        purpose: &str,
        _target: &str,
        name: &str,
        path: &Path,
    ) -> Result<(), CmdErr> {
        match purpose {
            "share" => self.share.save_to_downloads(name, path),
            "wallpaper" => self.share.set_wallpaper(name, path),
            _ => Err(CmdErr::Unsupported),
        }
    }

    fn on_phone_notification(&self, notif: PhoneNotification) {
        self.notifications.show(notif);
    }

    fn on_phone_notification_dismissed(&self, key: &str) {
        self.notifications.dismiss(key);
    }

    fn pad_move(&self, dx: f32, dy: f32) {
        self.input.mouse_move(dx, dy);
    }

    fn pad_scroll(&self, dx: f32, dy: f32) {
        self.input.mouse_scroll(dx, dy);
    }

    fn pad_button(&self, btn: &str, down: bool) {
        self.input.mouse_button(btn, down);
    }

    fn kbd_text(&self, text: &str) {
        self.input.type_text(text);
    }

    fn kbd_key(&self, key: &str, mods: &[String]) {
        self.input.press_key(key, mods);
    }

    fn monitors(&self) -> Vec<MonitorInfo> {
        self.screen.monitors()
    }

    fn screen_touch(&self, x_norm: f32, y_norm: f32, down: bool) {
        self.screen.touch(x_norm, y_norm, down);
    }
}
