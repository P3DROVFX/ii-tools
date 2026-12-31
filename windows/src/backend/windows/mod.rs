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
pub mod update;

use ::windows::Win32::System::WinRT::{RoInitialize, RoUninitialize, RO_INIT_MULTITHREADED};
use std::path::Path;
use std::sync::{mpsc, OnceLock};
use std::time::{Duration, Instant};

use crate::settings::{Feature, Settings};

use tokio::sync::broadcast;

use crate::backend::PlatformBackend;
use crate::protocol::{
    AudioState, ClipHistoryItem, CmdErr, HostEvent, PcMediaState, PhoneNotification,
};
use crate::screen::{FrameSource, MonitorInfo};

// COM and WinRT are initialized once per thread and only after authentication.
struct Runtime(bool);

impl Drop for Runtime {
    fn drop(&mut self) {
        if self.0 {
            unsafe { RoUninitialize() };
        }
    }
}

fn ensure_runtime() {
    thread_local! {
        static RUNTIME: Runtime = Runtime(unsafe { RoInitialize(RO_INIT_MULTITHREADED) }.is_ok());
    }
    RUNTIME.with(|_| {});
}

#[derive(Default)]
struct Interest {
    volume: bool,
    player: bool,
}

// Keep blocking WASAPI and GSMTC calls off the link thread. Sleep indefinitely
// without a listener, and skip the mixer when every phone is in quiet mode.
fn watch_audio(
    audio: audio::AudioController,
    tx: broadcast::Sender<HostEvent>,
    control: mpsc::Receiver<Interest>,
) {
    let media = media::MediaController::new();
    let mut interest = Interest::default();
    let mut last_volume = None;
    let mut last_media: Option<PcMediaState> = None;
    let mut sent_at = Instant::now();
    loop {
        if !interest.player {
            last_volume = None;
            last_media = None;
            let Ok(next) = control.recv() else { break };
            interest = next;
            continue;
        }
        match control.recv_timeout(Duration::from_secs(1)) {
            Ok(next) => {
                interest = next;
                continue;
            }
            Err(mpsc::RecvTimeoutError::Disconnected) => break,
            Err(mpsc::RecvTimeoutError::Timeout) => {}
        }
        ensure_runtime();
        if interest.volume {
            let volume = audio.snapshot();
            if volume != last_volume {
                if let Some(st) = &volume {
                    let _ = tx.send(HostEvent::AudioChanged(st.clone()));
                }
                last_volume = volume;
            }
        }
        let player = media.snapshot();
        if is_news(last_media.as_ref(), player.as_ref(), sent_at.elapsed()) {
            let _ = tx.send(HostEvent::MediaChanged(player.clone()));
            last_media = player;
            sent_at = Instant::now();
        }
    }
}

/// Whether the phone, which got `sent` this long ago, has to hear what plays now.
fn is_news(sent: Option<&PcMediaState>, now: Option<&PcMediaState>, since: Duration) -> bool {
    match (sent, now) {
        (None, None) => false,
        (Some(a), Some(b)) => {
            a.id != b.id
                || a.title != b.title
                || a.artist != b.artist
                || a.playing != b.playing
                || a.rate != b.rate
                || a.length != b.length
                || expected(a, since).abs_diff(b.position) > 2500
        }
        _ => true,
    }
}

/// Where the phone shows the track, `since` it was sent: only a jump is news.
fn expected(sent: &PcMediaState, since: Duration) -> i64 {
    if !sent.playing {
        return sent.position;
    }
    let position = sent.position + (since.as_millis() as f64 * sent.rate) as i64;
    if sent.length > 0 {
        position.min(sent.length)
    } else {
        position
    }
}

pub struct WindowsBackend {
    interest: OnceLock<mpsc::Sender<Interest>>,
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
            interest: OnceLock::new(),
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
    fn start_watchers(&self, tx: broadcast::Sender<HostEvent>) {
        ensure_runtime();
        self.system.start_watcher(tx.clone());
        self.clipboard
            .start_watcher(tx.clone(), self.system.lock_flag());
        let (control, rx) = mpsc::channel();
        let _ = self.interest.set(control);
        let audio = self.audio.clone();
        std::thread::spawn(move || watch_audio(audio, tx, rx));
    }

    fn set_watchers(&self, settings: &Settings, connected: bool, foreground: bool) {
        self.clipboard
            .set_active(connected && settings.enabled(Feature::Clipboard));
        if let Some(control) = self.interest.get() {
            let player = connected && settings.enabled(Feature::Audio);
            let _ = control.send(Interest {
                player,
                volume: player && foreground,
            });
        }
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

    fn clipboard_text(&self) -> Option<String> {
        (!self.is_locked()).then(clipboard::current_text).flatten()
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

    fn on_phone_notification(&self, tag: String, notif: &PhoneNotification) {
        self.notifications.show(tag, notif);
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

    fn frame_source(&self, width: usize, height: usize) -> Result<Box<dyn FrameSource>, String> {
        screen::Desktop::new(width, height).map(|source| Box::new(source) as Box<dyn FrameSource>)
    }

    fn screen_touch(&self, x_norm: f32, y_norm: f32, down: bool) {
        self.screen.touch(x_norm, y_norm, down);
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn a_jump_or_another_speed_is_news_and_playing_on_is_not() {
        let sent = PcMediaState {
            id: "player".into(),
            app: "Player".into(),
            title: "Podcast".into(),
            artist: String::new(),
            album: String::new(),
            playing: true,
            position: 10_000,
            length: 600_000,
            rate: 1.0,
            can_play: true,
            can_pause: true,
            can_next: false,
            can_previous: false,
            can_seek: true,
            url: String::new(),
        };
        let at = |position, rate| PcMediaState {
            position,
            rate,
            ..sent.clone()
        };
        let second = Duration::from_secs(1);
        let news = |now: &PcMediaState| is_news(Some(&sent), Some(now), second);
        assert!(!news(&at(11_000, 1.0)));
        assert!(news(&at(60_000, 1.0)));
        assert!(news(&at(11_000, 1.5)));
    }
}
