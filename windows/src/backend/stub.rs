use super::*;
use crate::protocol::AudioNode;
use std::sync::Mutex;

/// In-memory stub backend for testing the `iilink/1` Windows host profile on Linux.
pub struct StubBackend {
    /// The touchpad and keyboard calls, in order.
    pub input: Mutex<Vec<String>>,
    locked: Mutex<bool>,
    audio: Mutex<AudioState>,
    pub copied: Mutex<Option<String>>,
    media: Mutex<PcMediaState>,
    clips: Mutex<Vec<ClipHistoryItem>>,
    /// The last file received, for the tests to compare.
    #[cfg(test)]
    pub received: Mutex<Vec<u8>>,
}

impl StubBackend {
    pub fn new() -> Self {
        Self {
            input: Mutex::default(),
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
            copied: Mutex::default(),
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
            #[cfg(test)]
            received: Mutex::default(),
        }
    }
}

impl StubBackend {
    fn input(&self, event: String) {
        self.input.lock().unwrap().push(event);
    }
}

struct Pattern(Vec<u8>);

impl FrameSource for Pattern {
    fn capture(&mut self) -> Result<&[u8], String> {
        Ok(&self.0)
    }
}

impl PlatformBackend for StubBackend {
    fn frame_source(&self, width: usize, height: usize) -> Result<Box<dyn FrameSource>, String> {
        // A synthetic image exercises the real encoder without touching a desktop.
        let mut pixels = vec![0; width * height * 4];
        for (i, pixel) in pixels.as_chunks_mut::<4>().0.iter_mut().enumerate() {
            pixel[0] = (i % width * 255 / width) as u8;
            pixel[2] = (i / width * 255 / height) as u8;
        }
        Ok(Box::new(Pattern(pixels)))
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
        for node in a
            .outputs
            .iter_mut()
            .chain(a.inputs.iter_mut())
            .chain(a.apps.iter_mut())
        {
            if node.id == id {
                node.vol = vol;
                return Ok(());
            }
        }
        Err(CmdErr::NotFound)
    }

    fn set_mute(&self, id: i32, mute: bool) -> Result<(), CmdErr> {
        let a = &mut *self.audio.lock().unwrap();
        for node in a
            .outputs
            .iter_mut()
            .chain(a.inputs.iter_mut())
            .chain(a.apps.iter_mut())
        {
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

    fn clipboard_text(&self) -> Option<String> {
        self.copied.lock().unwrap().clone()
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
        #[cfg(test)]
        {
            *self.received.lock().unwrap() = std::fs::read(path).unwrap();
        }
        let _ = std::fs::remove_file(path);
        Ok(())
    }

    fn on_phone_notification(&self, tag: String, notif: &PhoneNotification) {
        println!("[stub] toast: {tag} [{}]", notif.app);
    }

    fn on_phone_notification_dismissed(&self, key: &str) {
        println!("[stub] dismiss toast: {key}");
    }

    fn pad_move(&self, dx: f32, dy: f32) {
        self.input(format!("move {dx} {dy}"));
    }

    fn pad_scroll(&self, dx: f32, dy: f32) {
        self.input(format!("scroll {dx} {dy}"));
    }

    fn pad_button(&self, btn: &str, down: bool) {
        self.input(format!("button {btn} {down}"));
    }
}
