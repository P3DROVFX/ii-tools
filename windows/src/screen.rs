//! The link arms a single mirror. Only its authenticated side socket starts
//! capture. Dropping the control connection also stops the capture thread.
use std::sync::{Arc, Mutex};
use std::time::{Duration, Instant};

use futures_util::{SinkExt, StreamExt};
use openh264::encoder::{
    BitRate, Complexity, Encoder, EncoderConfig, FrameRate, FrameType, IntraFramePeriod,
    RateControlMode, UsageType,
};
use openh264::formats::{BgraSliceU8, YUVBuffer};
use openh264::{OpenH264API, Timestamp};
use serde_json::{json, Value};
use tokio::net::TcpStream;
use tokio::sync::{mpsc, oneshot, watch};
use tokio_rustls::server::TlsStream;
use tokio_tungstenite::tungstenite::Message;
use tokio_tungstenite::WebSocketStream;

use crate::backend::PlatformBackend;
use crate::identity::{constant_time_eq, random_hex};
use crate::settings::{Feature, Settings};

type Socket = WebSocketStream<TlsStream<TcpStream>>;

pub struct MonitorInfo {
    pub name: String,
    pub w: u32,
    pub h: u32,
    pub focused: bool,
}

pub trait FrameSource {
    /// Packed top-down BGRA. Implementations stay on the worker that created them.
    fn capture(&mut self) -> Result<&[u8], String>;
}

#[derive(Clone, Copy)]
struct Format {
    width: usize,
    height: usize,
    fps: u32,
    bitrate: u32,
    adaptive: bool,
}

impl Format {
    fn new(monitor: &MonitorInfo, request: &Value) -> Self {
        let (w, h) = (monitor.w.max(2) as f64, monitor.h.max(2) as f64);
        let scale = request["res"]
            .as_f64()
            .unwrap_or(1.0)
            .clamp(0.5, 1.0)
            .min(1920.0 / w.max(h))
            .min(1080.0 / w.min(h));
        let even = |n: f64| ((n * scale).round() as usize).max(16) & !1;
        // Android sends Mbps on the control link and bits/s on the quality channel.
        let rate = request["bitrate"].as_u64().unwrap_or(16);
        Self {
            width: even(w),
            height: even(h),
            fps: request["fps"].as_u64().unwrap_or(60).clamp(15, 60) as u32,
            bitrate: if rate < 1000 { rate * 1_000_000 } else { rate }.clamp(1_000_000, 80_000_000)
                as u32,
            adaptive: request["adaptive"].as_bool().unwrap_or(true),
        }
    }

    fn encoder(&self) -> Result<Encoder, String> {
        let config = EncoderConfig::new()
            .usage_type(UsageType::ScreenContentRealTime)
            .complexity(Complexity::Low)
            .adaptive_quantization(false)
            .background_detection(false)
            .rate_control_mode(RateControlMode::Bitrate)
            .bitrate(BitRate::from_bps(self.bitrate))
            .max_frame_rate(FrameRate::from_hz(self.fps as f32))
            .intra_frame_period(IntraFramePeriod::from_num_frames(self.fps * 2));
        Encoder::with_api_config(OpenH264API::from_source(), config).map_err(|e| e.to_string())
    }
}

struct Slot {
    owner: u64,
    token: String,
    format: Format,
    expires: Instant,
    cancel: Option<oneshot::Sender<()>>,
    control: mpsc::Sender<Value>,
}

#[derive(Default)]
pub struct ScreenRegistry(Mutex<Option<Slot>>);

impl ScreenRegistry {
    pub fn start(
        &self,
        owner: u64,
        monitor: &MonitorInfo,
        request: &Value,
        control: mpsc::Sender<Value>,
    ) -> Value {
        let mut slot = self.0.lock().unwrap();
        if slot
            .as_ref()
            .is_some_and(|s| s.owner != owner && (s.cancel.is_some() || s.expires > Instant::now()))
        {
            return json!({"t":"screen","err":"busy"});
        }
        let token = random_hex(16);
        let format = Format::new(monitor, request);
        let ready = json!({
            "t":"screen", "state":"ready", "mode":"mirror", "transport":"wifi",
            "token":token, "output":monitor.name, "screens":1, "w":format.width, "h":format.height
        });
        *slot = Some(Slot {
            owner,
            token,
            format,
            expires: Instant::now() + Duration::from_secs(60),
            cancel: None,
            control,
        });
        ready
    }

    pub fn stop(&self, owner: Option<u64>, notify: bool) {
        let mut slot = self.0.lock().unwrap();
        if let Some(current) = &*slot {
            if owner.is_some_and(|id| current.owner != id) {
                return;
            }
            if notify {
                let _ = current
                    .control
                    .try_send(json!({"t":"screen","state":"stopped"}));
            }
            *slot = None;
        }
    }

    #[cfg(any(windows, test))]
    pub fn active_owner(&self) -> Option<u64> {
        self.0
            .lock()
            .unwrap()
            .as_ref()
            .filter(|s| s.cancel.is_some())
            .map(|s| s.owner)
    }

    fn attach(&self, token: &str) -> Option<(Format, oneshot::Receiver<()>)> {
        let mut guard = self.0.lock().unwrap();
        let slot = guard.as_mut()?;
        if slot.expires < Instant::now()
            || slot.cancel.is_some()
            || !constant_time_eq(&slot.token, token)
        {
            return None;
        }
        let (tx, rx) = oneshot::channel();
        slot.cancel = Some(tx);
        Some((slot.format, rx))
    }

    fn detach(&self, token: &str, failed: bool) {
        let mut guard = self.0.lock().unwrap();
        let Some(slot) = guard.as_mut().filter(|s| s.token == token) else {
            return;
        };
        if failed {
            let _ = slot.control.try_send(json!({"t":"screen","err":"encoder"}));
            *guard = None;
        } else {
            // ScreenSocket retries the same token for nine seconds after a Wi-Fi drop.
            slot.cancel = None;
            slot.expires = Instant::now() + Duration::from_secs(10);
        }
    }
}

pub async fn handle_screen_ws(mut ws: Socket, state: Arc<crate::server::ServerState>) {
    let Ok(Some(Ok(Message::Text(txt)))) =
        tokio::time::timeout(Duration::from_secs(5), ws.next()).await
    else {
        return;
    };
    let Ok(v) = serde_json::from_str::<Value>(&txt) else {
        return;
    };
    if v["t"] != "hello"
        || state.backend.is_locked()
        || !state.settings.borrow().enabled(Feature::Mirror)
    {
        return;
    }
    let Some(token) = v["token"].as_str() else {
        return;
    };
    let Some((format, cancel)) = state.screens.attach(token) else {
        return;
    };
    state.changed();
    let failed = tokio::select! {
        biased;
        _ = cancel => false,
        result = stream(ws, state.backend.clone(), format, state.settings.subscribe()) => result,
    };
    state.screens.detach(token, failed);
    state.changed();
}

struct VideoFrame {
    config: Vec<u8>,
    picture: Vec<u8>,
    capture: Instant,
}

fn packet(kind: u8, pts: u64) -> Vec<u8> {
    let mut data = vec![kind];
    data.extend_from_slice(&pts.to_be_bytes());
    data
}

fn capture(
    backend: Arc<dyn PlatformBackend>,
    mut format: Format,
    frames: mpsc::Sender<VideoFrame>,
    mut tuning: watch::Receiver<u32>,
    start: Instant,
) -> Result<(), String> {
    let size = (format.width, format.height);
    let mut source = backend.frame_source(size.0, size.1)?;
    let mut yuv = YUVBuffer::new(size.0, size.1);
    let mut encoder = format.encoder()?;
    let period = Duration::from_secs_f64(1.0 / f64::from(format.fps));
    while !frames.is_closed() && !backend.is_locked() {
        let now = Instant::now();
        let pts = now.duration_since(start).as_micros() as u64;
        if tuning.has_changed().unwrap_or(false) {
            let rate = *tuning.borrow_and_update();
            if rate == format.bitrate {
                encoder.force_intra_frame();
            } else {
                format.bitrate = rate;
                encoder = format.encoder()?;
            }
        }
        yuv.read_bgra8(BgraSliceU8::new(source.capture()?, size));
        let encoded = encoder
            .encode_at(&yuv, Timestamp::from_millis(pts / 1000))
            .map_err(|e| e.to_string())?;
        if encoded.frame_type() != FrameType::Skip {
            // MediaCodec expects one whole access unit, even when a picture has multiple slices.
            let mut config = packet(0, pts);
            let mut picture = packet(
                if encoded.frame_type() == FrameType::IDR {
                    2
                } else {
                    1
                },
                pts,
            );
            for i in 0..encoded.num_layers() {
                let Some(layer) = encoded.layer(i) else {
                    continue;
                };
                for j in 0..layer.nal_count() {
                    if let Some(nal) = layer.nal_unit(j) {
                        if layer.is_video() {
                            picture.extend_from_slice(nal)
                        } else {
                            config.extend_from_slice(nal)
                        }
                    }
                }
            }
            if picture.len() > 9
                && frames
                    .blocking_send(VideoFrame {
                        config,
                        picture,
                        capture: now,
                    })
                    .is_err()
            {
                break;
            }
        }
        std::thread::sleep(period.saturating_sub(now.elapsed()));
    }
    Ok(())
}

struct Pointer {
    backend: Arc<dyn PlatformBackend>,
    down: bool,
}

impl Pointer {
    fn release(&mut self) {
        if self.down {
            self.backend.pad_button("left", false);
            self.down = false;
        }
    }
}

impl Drop for Pointer {
    fn drop(&mut self) {
        self.release();
    }
}

async fn send(ws: &mut Socket, msg: Message) -> bool {
    matches!(
        tokio::time::timeout(Duration::from_secs(4), ws.send(msg)).await,
        Ok(Ok(()))
    )
}

async fn stream(
    mut ws: Socket,
    backend: Arc<dyn PlatformBackend>,
    format: Format,
    mut settings: watch::Receiver<Settings>,
) -> bool {
    let started = Instant::now();
    let (tx, mut frames) = mpsc::channel(1);
    let (tune, rx) = watch::channel(format.bitrate);
    let mut pointer = Pointer {
        backend: backend.clone(),
        down: false,
    };
    if std::thread::Builder::new()
        .name("ii-mirror".into())
        .spawn(move || {
            if let Err(e) = capture(backend, format, tx, rx, started) {
                eprintln!("[mirror] {e}");
            }
        })
        .is_err()
    {
        return true;
    }
    let mut adaptive = format.adaptive;
    let mut ceiling = format.bitrate;
    let mut rate = ceiling;
    let mut last_idr = started;
    let mut last_stats = started;
    let (mut count, mut bytes, mut worst_ms) = (0u32, 0usize, 0u128);
    let mut first = true;
    loop {
        tokio::select! {
            frame = frames.recv() => {
                let Some(frame) = frame else { return true };
                if pointer.backend.is_locked() { return false; }
                if first {
                    let info = json!({"t":"encoder","encoder":"openh264","refresh":false});
                    if !send(&mut ws, Message::Text(info.to_string().into())).await { return false; }
                    first = false;
                }
                if frame.config.len() > 9 && !send(&mut ws, Message::Binary(frame.config.into())).await {return false;}
                bytes += frame.picture.len();
                let cap = frame.capture.elapsed().as_millis();
                if !send(&mut ws, Message::Binary(frame.picture.into())).await {return false;}
                count += 1;
                worst_ms = worst_ms.max(frame.capture.elapsed().as_millis());
                let elapsed = last_stats.elapsed().as_millis();
                if elapsed >= 1000 {
                    let stats = json!({"t":"stats","encoder":"openh264","refresh":false,
                        "bitrate":rate,"max":ceiling,"fps":count * 1000 / elapsed as u32,
                        "kbps":bytes * 8 / elapsed as usize,"cap":cap as u64,"capmax":worst_ms as u64});
                    if !send(&mut ws, Message::Text(stats.to_string().into())).await {return false;}
                    if adaptive {
                        let next = if worst_ms > 150 { (rate * 7 / 10).max(1_000_000) }
                            else if worst_ms < 70 { (rate * 5 / 4).min(ceiling) } else { rate };
                        if next != rate { rate = next; tune.send_replace(rate); }
                    }
                    last_stats = Instant::now();
                    (count, bytes, worst_ms) = (0, 0, 0);
                }
            }
            _ = settings.changed() => {
                if !settings.borrow().enabled(Feature::Remote) { pointer.release(); }
            }
            msg = ws.next() => {
                let Some(Ok(msg)) = msg else {return false};
                match msg {
                    Message::Text(text) => {
                        let Ok(v) = serde_json::from_str::<Value>(&text) else {continue};
                        match v["t"].as_str() {
                            Some("ping") => {
                                let pong = json!({"t":"pong","id":v["id"],"now":started.elapsed().as_micros() as u64});
                                if !send(&mut ws, Message::Text(pong.to_string().into())).await {return false;}
                            }
                            Some("idr") if last_idr.elapsed() >= Duration::from_millis(450) => {
                                tune.send_replace(rate);
                                last_idr = Instant::now();
                            }
                            Some("quality") => {
                                if let Some(bps) = v["bitrate"].as_u64() {
                                    ceiling = bps.clamp(1_000_000, 80_000_000) as u32;
                                    adaptive = v["adaptive"].as_bool().unwrap_or(adaptive);
                                    rate = ceiling;
                                    tune.send_replace(rate);
                                }
                            }
                            Some("bye") => return false,
                            _ => {}
                        }
                    }
                    Message::Binary(data) if settings.borrow().enabled(Feature::Remote) && !pointer.backend.is_locked() => {
                        handle_input_packet(&data, &mut pointer);
                    }
                    Message::Close(_) => return false,
                    _ => {}
                }
            }
        }
    }
}

fn handle_input_packet(data: &[u8], pointer: &mut Pointer) {
    if data.is_empty() {
        return;
    }
    match data[0] {
        // [1][n] + n * [u8 id][u16 x][u16 y]
        1 if data.len() >= 2 => {
            let n = data[1] as usize;
            if n == 0 {
                pointer.release();
            } else if n <= 10 && data.len() == 2 + n * 5 {
                let x = u16::from_be_bytes([data[3], data[4]]) as f32 / 65535.0;
                let y = u16::from_be_bytes([data[5], data[6]]) as f32 / 65535.0;
                pointer.backend.screen_touch(x, y, !pointer.down);
                pointer.down = true;
            }
        }
        // [2][u16 n][utf-8] (dictation fragments carry a leading NUL)
        2 if data.len() >= 3 => {
            let n = u16::from_be_bytes([data[1], data[2]]) as usize;
            if data.len() >= 3 + n {
                let raw = &data[3..3 + n];
                let clean = raw.strip_prefix(&[0]).unwrap_or(raw);
                if let Ok(text) = std::str::from_utf8(clean) {
                    pointer.backend.kbd_text(text);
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
                    if mask & 1 != 0 {
                        mods.push("shift".into());
                    }
                    if mask & 2 != 0 {
                        mods.push("ctrl".into());
                    }
                    if mask & 4 != 0 {
                        mods.push("alt".into());
                    }
                    if mask & 8 != 0 {
                        mods.push("super".into());
                    }
                    pointer.backend.kbd_key(key, &mods);
                }
            }
        }
        _ => {}
    }
}
