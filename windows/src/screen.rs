//! Screen Mirror session registry and `/iilink/1/screen` WebSocket streamer (`iilink/1`).
//!
//! Supports Mirror mode (`screen`, `screenMirror`, `screenWifi`) over the link's TLS port:
//! - Control channel (`t: "screen"`, `a: "start"|"stop"|"monitors"`) arms a one-time token.
//! - Side WebSocket `/iilink/1/screen` authenticates with `{"t":"hello","token":"..."}`,
//!   streams Annex-B H.264 frames (`[u8 kind][u64 pts µs BE][Annex-B]`) from `ffmpeg`,
//!   and relays binary touch/keyboard frames (`[1]` touch, `[2]` text, `[3]` key) to the backend.

use std::sync::Arc;
use std::time::{Duration, Instant};

use futures_util::{SinkExt, StreamExt};
use serde_json::{json, Value};
use tokio::io::AsyncReadExt;
use tokio::net::TcpStream;
use tokio::process::Command;
use tokio::sync::Mutex;
use tokio_rustls::server::TlsStream;
use tokio_tungstenite::tungstenite::Message;
use tokio_tungstenite::WebSocketStream;

use crate::backend::PlatformBackend;
use crate::identity::random_hex;

const SESSION_TTL: Duration = Duration::from_secs(60);

#[derive(Debug, Clone)]
pub struct MonitorInfo {
    pub name: String,
    pub w: u32,
    pub h: u32,
    pub focused: bool,
}

pub struct ScreenSlot {
    pub sid: u64,
    pub token: String,
    pub w: u32,
    pub h: u32,
    pub fps: u32,
    pub bitrate: u32,
    pub expires_at: Instant,
}

pub struct ScreenRegistry {
    next_sid: Mutex<u64>,
    slot: Mutex<Option<ScreenSlot>>,
}

impl ScreenRegistry {
    pub fn new() -> Self {
        Self {
            next_sid: Mutex::new(1),
            slot: Mutex::new(None),
        }
    }

    pub async fn arm_mirror(&self, w: u32, h: u32, fps: u32, bitrate: u32) -> (u64, String) {
        let mut sid_guard = self.next_sid.lock().await;
        let sid = *sid_guard;
        *sid_guard += 1;
        drop(sid_guard);

        let token = random_hex(16);
        *self.slot.lock().await = Some(ScreenSlot {
            sid,
            token: token.clone(),
            w: w.max(320) & !1,
            h: h.max(240) & !1,
            fps: fps.clamp(15, 120),
            bitrate: bitrate.clamp(1_000_000, 50_000_000),
            expires_at: Instant::now() + SESSION_TTL,
        });
        (sid, token)
    }

    pub async fn stop(&self) {
        *self.slot.lock().await = None;
    }

    async fn take_matching(&self, token: &str) -> Option<ScreenSlot> {
        let mut guard = self.slot.lock().await;
        let matches = guard
            .as_ref()
            .map(|s| s.token == token && s.expires_at > Instant::now())
            .unwrap_or(false);
        if matches { guard.take() } else { None }
    }
}

pub async fn handle_screen_ws(
    mut ws: WebSocketStream<TlsStream<TcpStream>>,
    registry: Arc<ScreenRegistry>,
    backend: Arc<dyn PlatformBackend>,
) {
    let first = tokio::time::timeout(Duration::from_secs(5), ws.next()).await;
    let Ok(Some(Ok(Message::Text(txt)))) = first else {
        return;
    };
    let Ok(v) = serde_json::from_str::<Value>(&txt) else {
        return;
    };
    if v.get("t").and_then(Value::as_str) != Some("hello") {
        return;
    }
    let token = v.get("token").and_then(Value::as_str).unwrap_or("");
    let Some(slot) = registry.take_matching(token).await else {
        return;
    };

    let t0 = Instant::now();
    let Some((mut child, encoder_name)) = spawn_mirror_encoder(&slot) else {
        let _ = ws.close(None).await;
        return;
    };
    let Some(mut stdout) = child.stdout.take() else {
        let _ = child.kill().await;
        return;
    };

    let _ = ws
        .send(Message::Text(
            json!({"t":"encoder","encoder":encoder_name,"refresh":false})
                .to_string()
                .into(),
        ))
        .await;

    let mut read_buf = vec![0u8; 64 * 1024];
    let mut nal_buf: Vec<u8> = Vec::with_capacity(256 * 1024);
    let mut sps_pps: Vec<u8> = Vec::new();
    let mut touch_down = false;

    loop {
        tokio::select! {
            n = stdout.read(&mut read_buf) => {
                let Ok(n) = n else { break };
                if n == 0 { break; }
                nal_buf.extend_from_slice(&read_buf[..n]);
                let pts_us = t0.elapsed().as_micros() as u64;
                for unit in drain_annex_b_units(&mut nal_buf) {
                    let Some(nal_type) = h264_nal_type(&unit) else { continue };
                    match nal_type {
                        7 | 8 => {
                            sps_pps.extend_from_slice(&unit);
                            if nal_type == 8 && !sps_pps.is_empty() {
                                let pkt = build_video_packet(0, pts_us, &sps_pps);
                                if ws.send(Message::Binary(pkt.into())).await.is_err() {
                                    break;
                                }
                                sps_pps.clear();
                            }
                        }
                        5 => {
                            let pkt = build_video_packet(2, pts_us, &unit);
                            if ws.send(Message::Binary(pkt.into())).await.is_err() {
                                break;
                            }
                        }
                        1 => {
                            let pkt = build_video_packet(1, pts_us, &unit);
                            if ws.send(Message::Binary(pkt.into())).await.is_err() {
                                break;
                            }
                        }
                        _ => {}
                    }
                }
            }
            frame = ws.next() => {
                let Some(Ok(msg)) = frame else { break };
                match msg {
                    Message::Text(txt) => {
                        if let Ok(v) = serde_json::from_str::<Value>(&txt) {
                            if v.get("t").and_then(Value::as_str) == Some("ping") {
                                let id = v.get("id").and_then(Value::as_i64).unwrap_or(0);
                                let now_us = t0.elapsed().as_micros() as u64;
                                let _ = ws.send(Message::Text(json!({"t":"pong","id":id,"now":now_us}).to_string().into())).await;
                            }
                        }
                    }
                    Message::Binary(data) => {
                        handle_input_packet(&data, &mut touch_down, backend.as_ref());
                    }
                    Message::Close(_) => break,
                    _ => {}
                }
            }
        }
    }

    if touch_down {
        backend.screen_touch(0.0, 0.0, false);
    }
    let _ = child.kill().await;
}

fn spawn_mirror_encoder(slot: &ScreenSlot) -> Option<(tokio::process::Child, &'static str)> {
    let fps = slot.fps.to_string();
    let bitrate = format!("{}k", slot.bitrate / 1000);
    let gop = (slot.fps * 2).to_string();

    #[cfg(windows)]
    let encoders: &[(&str, &str)] = &[
        ("h264_nvenc", "nvenc"),
        ("h264_amf", "amf"),
        ("h264_qsv", "qsv"),
        ("libx264", "x264"),
    ];
    #[cfg(not(windows))]
    let encoders: &[(&str, &str)] = &[("libx264", "x264")];

    for &(codec, label) in encoders {
        let mut cmd = Command::new("ffmpeg");
        cmd.args(["-hide_banner", "-loglevel", "error"]);
        #[cfg(windows)]
        {
            cmd.args(["-f", "gdigrab", "-framerate", &fps, "-i", "desktop"]);
        }
        #[cfg(not(windows))]
        {
            let size = format!("{}x{}", slot.w, slot.h);
            cmd.args([
                "-f", "lavfi", "-re", "-i",
                &format!("testsrc2=size={size}:rate={fps}"),
            ]);
        }
        cmd.args([
            "-c:v", codec,
            "-b:v", &bitrate,
            "-g", &gop,
            "-pix_fmt", "yuv420p",
            "-bf", "0",
            "-f", "h264",
            "pipe:1",
        ]);
        if codec == "libx264" {
            cmd.args(["-preset", "ultrafast", "-tune", "zerolatency"]);
        }
        cmd.stdout(std::process::Stdio::piped())
            .stderr(std::process::Stdio::null());
        if let Ok(child) = cmd.spawn() {
            return Some((child, label));
        }
    }
    None
}

fn build_video_packet(kind: u8, pts_us: u64, payload: &[u8]) -> Vec<u8> {
    let mut pkt = Vec::with_capacity(9 + payload.len());
    pkt.push(kind);
    pkt.extend_from_slice(&pts_us.to_be_bytes());
    pkt.extend_from_slice(payload);
    pkt
}

/// Splits buffered Annex-B bytes into complete NAL units (keeping trailing incomplete unit in `buf`).
fn drain_annex_b_units(buf: &mut Vec<u8>) -> Vec<Vec<u8>> {
    let mut starts = Vec::new();
    let mut i = 0;
    while i + 3 < buf.len() {
        if buf[i] == 0 && buf[i + 1] == 0 && buf[i + 2] == 0 && buf[i + 3] == 1 {
            starts.push(i);
            i += 4;
        } else {
            i += 1;
        }
    }
    if starts.len() < 2 {
        return Vec::new();
    }
    let mut units = Vec::with_capacity(starts.len() - 1);
    for w in starts.windows(2) {
        units.push(buf[w[0]..w[1]].to_vec());
    }
    let keep_from = *starts.last().unwrap();
    buf.drain(..keep_from);
    units
}

fn h264_nal_type(unit: &[u8]) -> Option<u8> {
    if unit.len() > 4 && unit[0] == 0 && unit[1] == 0 && unit[2] == 0 && unit[3] == 1 {
        Some(unit[4] & 0x1F)
    } else {
        None
    }
}

fn handle_input_packet(data: &[u8], touch_down: &mut bool, backend: &dyn PlatformBackend) {
    if data.is_empty() {
        return;
    }
    match data[0] {
        // [1][n] + n * [u8 id][u16 x][u16 y]
        1 if data.len() >= 2 => {
            let n = data[1] as usize;
            if n == 0 {
                if *touch_down {
                    *touch_down = false;
                    backend.screen_touch(0.0, 0.0, false);
                }
            } else if data.len() >= 7 {
                let x = u16::from_be_bytes([data[3], data[4]]) as f32 / 65535.0;
                let y = u16::from_be_bytes([data[5], data[6]]) as f32 / 65535.0;
                *touch_down = true;
                backend.screen_touch(x, y, true);
            }
        }
        // [2][u16 n][utf-8] (dictation fragments carry a leading NUL)
        2 if data.len() >= 3 => {
            let n = u16::from_be_bytes([data[1], data[2]]) as usize;
            if data.len() >= 3 + n {
                let raw = &data[3..3 + n];
                let clean = raw.strip_prefix(&[0]).unwrap_or(raw);
                if let Ok(text) = std::str::from_utf8(clean) {
                    backend.kbd_text(text);
                }
            }
        }
        // [3][u8 n][name][u8 mods]
        3 if data.len() >= 3 => {
            let n = data[1] as usize;
            if data.len() >= 3 + n {
                if let Ok(key) = std::str::from_utf8(&data[2..2 + n]) {
                    let mask = data[2 + n];
                    let mut mods = Vec::new();
                    if mask & 1 != 0 { mods.push("shift".into()); }
                    if mask & 2 != 0 { mods.push("ctrl".into()); }
                    if mask & 4 != 0 { mods.push("alt".into()); }
                    if mask & 8 != 0 { mods.push("super".into()); }
                    backend.kbd_key(key, &mods);
                }
            }
        }
        _ => {}
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn annex_b_splitter_extracts_complete_nal_units() {
        let mut buf = vec![0, 0, 0, 1, 0x67, 1, 2, 0, 0, 0, 1, 0x68, 3, 0, 0, 0, 1, 0x65, 9];
        let units = drain_annex_b_units(&mut buf);
        assert_eq!(units.len(), 2);
        assert_eq!(h264_nal_type(&units[0]), Some(7));
        assert_eq!(h264_nal_type(&units[1]), Some(8));
        assert_eq!(h264_nal_type(&buf), Some(5));
    }
}
