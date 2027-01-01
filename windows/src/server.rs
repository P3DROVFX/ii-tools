use std::collections::HashMap;
use std::fs::{self, File};
use std::io::Write;
use std::path::Path;
use std::sync::{Arc, Mutex};
use std::time::{Duration, Instant};

use crate::devices::Devices;
#[cfg(any(windows, test))]
use crate::settings::Feature;
use crate::settings::{Feature::*, Settings};
use futures_util::{SinkExt, StreamExt};
#[cfg(not(windows))]
use qrcodegen::{QrCode, QrCodeEcc};
use serde_json::{json, Value};
use tokio::io::{AsyncRead, AsyncWrite};
use tokio::net::{TcpListener, TcpStream};
use tokio::sync::{broadcast, mpsc, watch, Semaphore};
use tokio_rustls::TlsAcceptor;
use tokio_tungstenite::tungstenite::Message;
use tokio_tungstenite::WebSocketStream;

use crate::backend::PlatformBackend;
use crate::discovery::{local_ipv4_addrs, send_wol, wake_adapters, Beacon, ANSWER_WAIT};
use crate::identity::{constant_time_eq, now_ms, random_hex, sha256_hex, Identity, Peer};
use crate::lane::{
    handle_lane_connection, Awaited, Completion, LaneRegistry, Upload, MAX_LANE_FILE_BYTES,
};
use crate::protocol::{
    audio_msg, clip_history_changed_msg, clip_history_msg, clip_text_msg, err_msg, ok_msg,
    pc_media_msg, state_msg, CmdErr, HostEvent,
};
use crate::screen::{handle_screen_ws, ScreenRegistry};

/// Every phone holds one connection, plus one for the mirror and one per file being sent.
const MAX_CONNECTIONS: usize = 64;
const MAX_WS_FILE_BYTES: u64 = 64 * 1024 * 1024;

/// Cursor pixels per millimetre of finger travel.
const PAD_SPEED: f32 = 14.0;
/// How far and how long a finger may go and still tap. Until it passes one of them the cursor
/// waits, so it doesn't slip off the target, and then catches up.
const TAP_MM: f32 = 1.5;
const TAP_TIME: Duration = Duration::from_millis(300);

type Finger = (u64, f32, f32);

#[derive(Default)]
struct PadTracker {
    width_mm: f32,
    height_mm: f32,
    prev_fingers: Vec<Finger>,
    /// Where each finger of this gesture went down.
    starts: Vec<Finger>,
    since: Option<Duration>,
    dragging: bool,
    travel_mm: f32,
    /// Movement not sent yet: the system only takes whole steps.
    carry: (f32, f32),
    max_fingers: usize,
}

impl PadTracker {
    fn reset(&mut self, w: f32, h: f32) {
        *self = Self {
            width_mm: w.max(40.0),
            height_mm: h.max(40.0),
            ..Self::default()
        };
    }

    fn update(&mut self, fingers: Vec<Finger>, now: Duration, backend: &dyn PlatformBackend) {
        if fingers.is_empty() {
            let quick = self
                .since
                .and_then(|t| now.checked_sub(t))
                .is_some_and(|d| d <= TAP_TIME);
            if !self.dragging && quick && self.travel_mm <= TAP_MM {
                let btn = if self.max_fingers >= 2 {
                    "right"
                } else {
                    "left"
                };
                backend.pad_button(btn, true);
                backend.pad_button(btn, false);
            }
            self.reset(self.width_mm, self.height_mm);
            return;
        }
        let since = *self.since.get_or_insert(now);
        self.max_fingers = self.max_fingers.max(fingers.len());
        for &(id, x, y) in &fingers {
            match self.starts.iter().find(|&&(start, _, _)| start == id) {
                Some(&(_, sx, sy)) => {
                    let mm = ((x - sx) * self.width_mm).hypot((y - sy) * self.height_mm);
                    self.travel_mm = self.travel_mm.max(mm);
                }
                None => self.starts.push((id, x, y)),
            }
        }
        if fingers.len() != self.prev_fingers.len() {
            // Pointing and scrolling don't share what is left over.
            self.carry = (0.0, 0.0);
        } else {
            let mut sum_dx = 0.0f32;
            let mut sum_dy = 0.0f32;
            let mut matched = 0usize;
            for &(id, x, y) in &fingers {
                if let Some(&(_, px, py)) = self.prev_fingers.iter().find(|&&(pid, _, _)| pid == id)
                {
                    sum_dx += x - px;
                    sum_dy += y - py;
                    matched += 1;
                }
            }
            if matched > 0 {
                self.carry.0 += sum_dx / matched as f32 * self.width_mm * PAD_SPEED;
                self.carry.1 += sum_dy / matched as f32 * self.height_mm * PAD_SPEED;
            }
            if self.dragging || self.travel_mm > TAP_MM || now.saturating_sub(since) > TAP_TIME {
                let (dx, dy) = (self.carry.0.trunc(), self.carry.1.trunc());
                self.carry.0 -= dx;
                self.carry.1 -= dy;
                if dx != 0.0 || dy != 0.0 {
                    match fingers.len() {
                        1 => backend.pad_move(dx, dy),
                        2 => backend.pad_scroll(dx * 2.0, -dy * 2.0),
                        _ => {}
                    }
                }
            }
        }
        self.prev_fingers = fingers;
    }
}

/// The on-screen mouse buttons a phone holds. Its release never comes when the link
/// drops or the permission goes away in the middle of a drag.
struct PadButtons {
    backend: Arc<dyn PlatformBackend>,
    held: Vec<&'static str>,
}

impl PadButtons {
    fn set(&mut self, btn: &str, down: bool) {
        let Some(btn) = ["left", "right", "middle"].into_iter().find(|b| *b == btn) else {
            return;
        };
        self.held.retain(|b| *b != btn);
        if down {
            self.held.push(btn);
        }
        self.backend.pad_button(btn, down);
    }

    fn release(&mut self) {
        for btn in self.held.drain(..) {
            self.backend.pad_button(btn, false);
        }
    }
}

impl Drop for PadButtons {
    fn drop(&mut self) {
        self.release();
    }
}

pub struct PairingWindow {
    pub secret: String,
    pub expires_ms: u64,
}

pub struct ServerState {
    pub beacon: Beacon,
    pub name: String,
    pub port: u16,
    pub identity: Identity,
    pub peers: Mutex<Vec<Peer>>,
    pub pairing: Mutex<Option<PairingWindow>>,
    pub backend: Arc<dyn PlatformBackend>,
    pub events: broadcast::Sender<HostEvent>,
    pub lanes: Arc<LaneRegistry>,
    pub screens: ScreenRegistry,
    pub devices: Devices,
    pub settings: watch::Sender<Settings>,
    pub updates: watch::Sender<()>,
    pub wanted: watch::Sender<bool>,
    /// Hash of the last copy each phone got or sent, so a reconnect doesn't repeat it.
    clips: Mutex<HashMap<String, String>>,
    watchers: std::sync::Once,
}

struct IncomingFile {
    file: File,
    upload: Upload,
    received: u64,
}

enum SlowJob {
    Command(Value, Instant),
    Finish(Upload, Instant),
}

// Each controller keeps its own order. Waiting for Windows must not stop the
// same phone's socket from reading touchpad, keyboard or ping frames.
fn job_queue(
    state: &Arc<ServerState>,
    replies: &mpsc::Sender<Completion>,
) -> mpsc::Sender<SlowJob> {
    let (tx, mut rx) = mpsc::channel::<SlowJob>(16);
    let state = state.clone();
    let replies = replies.clone();
    tokio::spawn(async move {
        while let Some(job) = rx.recv().await {
            if replies.is_closed() {
                break;
            }
            let state = state.clone();
            let replies = replies.clone();
            let _ = tokio::task::spawn_blocking(move || {
                if replies.is_closed() {
                    return;
                }
                let (id, action, result) = match &job {
                    SlowJob::Command(v, queued) => {
                        let id = v["id"].as_i64().unwrap_or(0);
                        let action = v["a"].as_str().unwrap_or("");
                        // The phone already gave up if a previous job took this long.
                        let result = if queued.elapsed() >= Duration::from_secs(5) {
                            Err(CmdErr::Timeout)
                        } else if !state.settings.borrow().allows_command(action) {
                            Err(CmdErr::Disabled)
                        } else {
                            handle_cmd(state.backend.as_ref(), action, v.get("arg"))
                        };
                        (id, action, result)
                    }
                    SlowJob::Finish(upload, queued) => {
                        let result = if queued.elapsed() >= Duration::from_secs(60) {
                            Err(CmdErr::Timeout)
                        } else if !state.settings.borrow().enabled(Sharing) {
                            Err(CmdErr::Disabled)
                        } else {
                            upload.finish(state.backend.as_ref())
                        };
                        (upload.id, "file", result)
                    }
                };
                if replies.blocking_send((id, result)).is_err() || result.is_err() {
                    return;
                }
                match action {
                    "volume" | "mute" | "default" => {
                        if let Some(audio) = state.backend.audio_state() {
                            let _ = state.events.send(HostEvent::AudioChanged(audio));
                        }
                    }
                    "pcMedia" => {
                        let _ = state
                            .events
                            .send(HostEvent::MediaChanged(state.backend.media_state()));
                    }
                    _ => {}
                }
            })
            .await;
        }
    });
    tx
}

/// Partial files of transfers that a crash or a power cut left behind.
fn remove_leftovers(dir: &Path) {
    for entry in fs::read_dir(dir).into_iter().flatten().flatten() {
        let path = entry.path();
        if path.extension().is_some_and(|e| e == "part") {
            let _ = fs::remove_file(path);
        }
    }
}

impl ServerState {
    pub fn new(
        name: String,
        port: u16,
        identity: Identity,
        backend: Arc<dyn PlatformBackend>,
    ) -> std::io::Result<Arc<Self>> {
        remove_leftovers(&identity.state_dir.join("incoming"));
        let settings = Settings::load(&identity.state_dir)?;
        let peers = identity.load_peers()?;
        Ok(Arc::new(Self {
            beacon: Beacon::load(&identity.state_dir),
            name,
            port,
            identity,
            backend,
            wanted: watch::channel(!peers.is_empty()).0,
            peers: Mutex::new(peers),
            pairing: Mutex::new(None),
            events: broadcast::channel(64).0,
            lanes: Arc::new(LaneRegistry::default()),
            screens: ScreenRegistry::default(),
            devices: Devices::default(),
            settings: watch::channel(settings).0,
            updates: watch::channel(()).0,
            clips: Mutex::default(),
            watchers: std::sync::Once::new(),
        }))
    }

    pub fn changed(&self) {
        let _ = self.updates.send(());
    }

    fn refresh_listener(&self) {
        let wanted =
            self.pairing.lock().unwrap().is_some() || !self.peers.lock().unwrap().is_empty();
        self.wanted.send_if_modified(|current| {
            let changed = *current != wanted;
            *current = wanted;
            changed
        });
        self.changed();
    }

    pub fn pair_uri_for(&self, secret: &str) -> String {
        let hosts = local_ipv4_addrs().join(",");
        let mut encoded_name = String::new();
        for b in self.name.bytes() {
            if b.is_ascii_alphanumeric() || b"-_.~".contains(&b) {
                encoded_name.push(b as char);
            } else {
                encoded_name.push_str(&format!("%{b:02X}"));
            }
        }
        format!(
            "iilink://pair?v=1&h={hosts}&p={}&fp={}&s={secret}&n={encoded_name}",
            self.port, self.identity.fingerprint
        )
    }

    pub fn open_pairing(self: &Arc<Self>) -> String {
        let secret = random_hex(16);
        let expires_ms = now_ms() + 5 * 60 * 1000;
        *self.pairing.lock().unwrap() = Some(PairingWindow {
            secret: secret.clone(),
            expires_ms,
        });
        self.refresh_listener();
        let weak = Arc::downgrade(self);
        tokio::spawn(async move {
            tokio::time::sleep(Duration::from_secs(300)).await;
            if let Some(state) = weak.upgrade() {
                let mut pairing = state.pairing.lock().unwrap();
                if pairing.as_ref().is_some_and(|w| w.expires_ms == expires_ms) {
                    *pairing = None;
                    drop(pairing);
                    state.refresh_listener();
                }
            }
        });
        self.pair_uri_for(&secret)
    }

    #[cfg(windows)]
    pub fn cancel_pairing(&self) {
        *self.pairing.lock().unwrap() = None;
        self.refresh_listener();
    }

    pub fn unpair(&self, id: &str) -> std::io::Result<()> {
        let mut peers = self.peers.lock().unwrap();
        let remaining: Vec<_> = peers.iter().filter(|p| p.id != id).cloned().collect();
        self.identity.save_peers(&remaining)?;
        *peers = remaining;
        drop(peers);
        self.clips.lock().unwrap().remove(id);
        self.devices.forget(self, id);
        self.beacon.addresses.set(id, None);
        self.refresh_listener();
        Ok(())
    }

    #[cfg(any(windows, test))]
    pub fn set_feature(&self, feature: Feature, on: bool) -> std::io::Result<()> {
        // The tray and the window can change two permissions at the same time.
        static CHANGING: Mutex<()> = Mutex::new(());
        let _changing = CHANGING.lock().unwrap();
        let mut settings = self.settings.borrow().clone();
        if settings.enabled(feature) == on {
            return Ok(());
        }
        settings.set(&self.identity.state_dir, feature, on)?;
        self.settings.send_replace(settings);
        self.devices.refresh_watchers(self);
        if !on {
            self.devices.clear(self, feature);
            if feature == Mirror {
                self.screens.stop(None, true);
            }
        }
        self.changed();
        Ok(())
    }

    /// Whether the phone still needs `text`.
    fn new_clip(&self, peer: &str, text: &str) -> bool {
        self.clips.lock().unwrap().get(peer) != Some(&sha256_hex(text))
    }

    /// Notes that the phone has the copy with this hash.
    fn has_clip(&self, peer: &str, hash: String) {
        self.clips.lock().unwrap().insert(peer.to_string(), hash);
    }

    fn authenticate(&self, first: &Value) -> std::io::Result<(Option<String>, Value)> {
        let error = |code: &str| (None, json!({"t":"authErr","code":code}));
        match first["t"].as_str() {
            Some("pair") => {
                let mut guard = self.pairing.lock().unwrap();
                let Some(w) = guard.as_ref() else {
                    return Ok(error("not_pairing"));
                };
                if now_ms() > w.expires_ms
                    || !constant_time_eq(&w.secret, first["secret"].as_str().unwrap_or(""))
                {
                    return Ok(error("bad_secret"));
                }
                let id = random_hex(6);
                let token = random_hex(32);
                let short = |s: &str| s.chars().take(128).collect::<String>();
                let peer = Peer {
                    id: id.clone(),
                    name: short(first["name"].as_str().unwrap_or("Phone")),
                    model: short(first["model"].as_str().unwrap_or("")),
                    token_hash: sha256_hex(&token),
                    paired_at: now_ms(),
                    last_seen: now_ms(),
                };
                let mut peers = self.peers.lock().unwrap();
                peers.push(peer);
                if let Err(e) = self.identity.save_peers(&peers) {
                    peers.pop();
                    return Err(e);
                }
                *guard = None;
                let paired = json!({"t":"paired","id":id,"token":token,"name":self.name});
                Ok((Some(id), paired))
            }
            Some("auth") => {
                let id = first["id"].as_str().unwrap_or("");
                let token = first["token"].as_str().unwrap_or("");
                let mut peers = self.peers.lock().unwrap();
                let Some(peer) = peers.iter_mut().find(|p| p.id == id) else {
                    return Ok(error("unknown_device"));
                };
                if !constant_time_eq(&peer.token_hash, &sha256_hex(token)) {
                    return Ok(error("bad_token"));
                }
                peer.last_seen = now_ms();
                self.identity.save_peers(&peers)?;
                Ok((Some(id.to_string()), json!({"t":"authOk","name":self.name})))
            }
            _ => Ok(error("expected_auth")),
        }
    }
}

#[cfg(not(windows))]
pub fn print_terminal_qr(uri: &str) {
    println!("\nPair URI:\n  {uri}\n");
    if let Ok(qr) = QrCode::encode_text(uri, QrCodeEcc::Low) {
        let border = 2;
        for y in -border..qr.size() + border {
            let mut line = String::new();
            for x in -border..qr.size() + border {
                line.push_str(if qr.get_module(x, y) { "██" } else { "  " });
            }
            println!("{line}");
        }
        println!();
    }
}

pub async fn run_server(state: Arc<ServerState>) -> Result<(), Box<dyn std::error::Error>> {
    let listener = TcpListener::bind(("0.0.0.0", state.port)).await?;
    println!(
        "[server] listening on TLS :{} (fp={}…)",
        state.port,
        &state.identity.fingerprint[..12]
    );
    run_server_on(listener, state).await
}

pub async fn run_server_on(
    listener: TcpListener,
    state: Arc<ServerState>,
) -> Result<(), Box<dyn std::error::Error>> {
    let acceptor = TlsAcceptor::from(state.identity.tls_config.clone());
    let slots = Arc::new(Semaphore::new(MAX_CONNECTIONS));

    loop {
        // One connection that fails to open says nothing about the next.
        let (stream, addr) = match listener.accept().await {
            Ok(accepted) => accepted,
            Err(e) => {
                eprintln!("[server] accept: {e}");
                tokio::time::sleep(Duration::from_millis(100)).await;
                continue;
            }
        };
        let Ok(slot) = slots.clone().try_acquire_owned() else {
            continue;
        };
        // Input, answers and mirrored frames are small writes that Nagle would hold back.
        let _ = stream.set_nodelay(true);
        let acceptor = acceptor.clone();
        let state = state.clone();
        tokio::spawn(async move {
            let _slot = slot;
            let mut peek = [0u8; 1];
            let Ok(Ok(1)) =
                tokio::time::timeout(Duration::from_secs(10), stream.peek(&mut peek)).await
            else {
                return;
            };
            if peek == *b"I" {
                handle_lane_connection(
                    stream,
                    acceptor,
                    state.lanes.clone(),
                    state.backend.clone(),
                )
                .await;
                return;
            }
            if let Err(e) = handle_client(stream, acceptor, state).await {
                eprintln!("[server] {addr} closed: {e}");
            }
        });
    }
}

/// Sends a copy and right behind it a ping with its hash, which this returns: a write also
/// succeeds on a connection that is already dead, but only a phone that read the copy answers.
async fn send_clip<S>(
    ws: &mut WebSocketStream<S>,
    text: &str,
) -> Result<String, tokio_tungstenite::tungstenite::Error>
where
    S: AsyncRead + AsyncWrite + Unpin,
{
    let hash = sha256_hex(text);
    ws.send(Message::Text(clip_text_msg(text).to_string().into()))
        .await?;
    ws.send(Message::Ping(hash.clone().into_bytes().into()))
        .await?;
    Ok(hash)
}

async fn handle_client(
    stream: TcpStream,
    acceptor: TlsAcceptor,
    state: Arc<ServerState>,
) -> Result<(), Box<dyn std::error::Error + Send + Sync>> {
    let addr = stream.peer_addr().ok().map(|a| a.ip());
    let handshake = Duration::from_secs(10);
    let tls_stream = tokio::time::timeout(handshake, acceptor.accept(stream)).await??;
    let mut req_path = String::new();
    let mut ws = tokio::time::timeout(
        handshake,
        tokio_tungstenite::accept_hdr_async(
            tls_stream,
            |req: &tokio_tungstenite::tungstenite::handshake::server::Request,
             resp: tokio_tungstenite::tungstenite::handshake::server::Response| {
                req_path = req.uri().path().to_string();
                Ok(resp)
            },
        ),
    )
    .await??;

    if req_path == "/iilink/1/screen" {
        handle_screen_ws(ws, state).await;
        return Ok(());
    }

    if req_path != "/iilink/1" {
        return Ok(());
    }
    // First frame must be `pair` or `auth`.
    let first = match tokio::time::timeout(Duration::from_secs(10), ws.next()).await? {
        Some(Ok(Message::Text(txt))) => serde_json::from_str::<Value>(&txt)?,
        _ => return Ok(()),
    };

    let (id, reply) = state.authenticate(&first)?;
    let Some(authed_peer_id) = id else {
        ws.send(Message::Text(reply.to_string().into())).await?;
        return Ok(());
    };
    state
        .watchers
        .call_once(|| state.backend.start_watchers(state.events.clone()));
    if addr.is_some() {
        state.beacon.addresses.set(&authed_peer_id, addr);
    }
    let (session, mut commands) = state.devices.connect(state.clone(), authed_peer_id.clone());
    let mut changes = state.settings.subscribe();
    let mut checks = state.beacon.check.subscribe();
    let mut answer_by: Option<tokio::time::Instant> = None;
    let mut rx = state.events.subscribe();
    ws.send(Message::Text(reply.to_string().into())).await?;

    let wake = wake_adapters();
    let mut settings = changes.borrow_and_update().clone();
    let hello = settings.hello(&state.name, &local_ipv4_addrs(), &wake);
    ws.send(Message::Text(hello.to_string().into())).await?;
    ws.send(Message::Text(
        state_msg(state.backend.is_locked()).to_string().into(),
    ))
    .await?;
    if settings.enabled(Audio) {
        if let Some(audio) = state.backend.audio_state() {
            ws.send(Message::Text(audio_msg(&audio).to_string().into()))
                .await?;
        }
        ws.send(Message::Text(
            pc_media_msg(state.backend.media_state().as_ref())
                .to_string()
                .into(),
        ))
        .await?;
    }

    // Hash of the last copy sent, until the phone answers that it has it.
    let mut clip_sent: Option<String> = None;
    if settings.enabled(Clipboard) && !state.backend.is_locked() {
        // What was copied while this phone was away.
        let copied = state.backend.clipboard_text();
        if let Some(text) = copied.filter(|t| state.new_clip(&authed_peer_id, t)) {
            clip_sent = Some(send_clip(&mut ws, &text).await?);
        }
    }

    let mut ping_interval = tokio::time::interval(Duration::from_secs(60));
    ping_interval.tick().await;
    let mut lost = false;

    let (replies, mut results) = mpsc::channel::<Completion>(32);
    let audio_jobs = job_queue(&state, &replies);
    let media_jobs = job_queue(&state, &replies);
    let share_jobs = job_queue(&state, &replies);

    let mut quiet = false;
    // The latest copy while the phone's screen is off.
    let mut held_clip: Option<String> = None;
    let mut clip_history_sub = false;
    let mut incoming: Option<IncomingFile> = None;
    let mut pad = PadTracker::default();
    let pad_clock = Instant::now();
    let mut buttons = PadButtons {
        backend: state.backend.clone(),
        held: Vec::new(),
    };
    let (mut lane_done_tx, mut lane_done_rx) = tokio::sync::mpsc::channel::<Completion>(8);
    // Files on a lane that the phone still waits to hear about.
    let mut lane_files: Vec<Awaited> = Vec::new();

    loop {
        tokio::select! {
            biased;
            command = commands.recv() => {
                let Some(command) = command else { break };
                ws.send(Message::Text(command.to_string().into())).await?;
                if command["t"] == "unpaired" { break; }
            }
            _ = changes.changed() => {
                let old = std::mem::replace(&mut settings, changes.borrow_and_update().clone());
                held_clip = held_clip.filter(|_| settings.enabled(Clipboard));
                if !settings.enabled(Clipboard) { clip_history_sub = false; }
                if !settings.enabled(Remote) {
                    pad.reset(100.0, 60.0);
                    buttons.release();
                }
                if !settings.enabled(Sharing) {
                    (lane_done_tx, lane_done_rx) = tokio::sync::mpsc::channel(8);
                    for id in lane_files.drain(..).filter(Awaited::open).map(|f| f.id).chain(incoming.take().map(|f| f.upload.id)) {
                        ws.send(Message::Text(err_msg(id, CmdErr::Disabled).to_string().into())).await?;
                    }
                }
                let hello = settings.hello(&state.name, &local_ipv4_addrs(), &wake);
                ws.send(Message::Text(hello.to_string().into())).await?;
                if old.enabled(Audio) != settings.enabled(Audio) {
                    let media = if settings.enabled(Audio) {
                        if !quiet {
                            if let Some(audio) = state.backend.audio_state() {
                                ws.send(Message::Text(audio_msg(&audio).to_string().into())).await?;
                            }
                        }
                        state.backend.media_state()
                    } else { None };
                    ws.send(Message::Text(pc_media_msg(media.as_ref()).to_string().into())).await?;
                }
            }
            Some((id, res)) = results.recv() => {
                let reply = match res {
                    Ok(()) => ok_msg(id),
                    Err(e) => err_msg(id, e),
                };
                ws.send(Message::Text(reply.to_string().into())).await?;
            }
            Some((id, res)) = lane_done_rx.recv() => {
                lane_files.retain(|f| f.id != id);
                let reply = match res {
                    Ok(()) => ok_msg(id),
                    Err(e) => err_msg(id, e),
                };
                let _ = ws.send(Message::Text(reply.to_string().into())).await;
            }
            _ = ping_interval.tick() => {
                if ws.send(Message::Ping(Vec::new().into())).await.is_err() {
                    break;
                }
            }
            _ = checks.changed() => {
                answer_by = Some(tokio::time::Instant::now() + ANSWER_WAIT);
                if ws.send(Message::Ping(Vec::new().into())).await.is_err() {
                    lost = true;
                    break;
                }
            }
            ev = rx.recv() => {
                let Ok(ev) = ev else { continue };
                match ev {
                    HostEvent::LockChanged(locked) => {
                        // The lock screen takes no input: let go once the desktop is back.
                        if !locked { buttons.release(); }
                        if locked {
                            (lane_done_tx, lane_done_rx) = tokio::sync::mpsc::channel(8);
                            for id in lane_files.drain(..).filter(Awaited::open).map(|f| f.id).chain(incoming.take().map(|f| f.upload.id)) {
                                ws.send(Message::Text(err_msg(id, CmdErr::Locked).to_string().into())).await?;
                            }
                            state.screens.stop(None, true);
                            state.changed();
                        }
                        if !quiet {
                            let _ = ws.send(Message::Text(state_msg(locked).to_string().into())).await;
                            // The phone may have woken while the desktop was still locked.
                            if !locked && settings.enabled(Clipboard) && !state.backend.is_locked() {
                                if let Some(text) = held_clip.take() {
                                    clip_sent = send_clip(&mut ws, &text).await.ok();
                                }
                            }
                        }
                    }
                    HostEvent::AudioChanged(audio) if settings.enabled(Audio) => {
                        if !quiet {
                            let _ = ws.send(Message::Text(audio_msg(&audio).to_string().into())).await;
                        }
                    }
                    HostEvent::MediaChanged(media) if settings.enabled(Audio) => {
                        // PC media updates reach the lockscreen even while quiet.
                        let _ = ws.send(Message::Text(pc_media_msg(media.as_ref()).to_string().into())).await;
                    }
                    HostEvent::ClipboardText(text) if settings.enabled(Clipboard) && !state.backend.is_locked() => {
                        if quiet {
                            held_clip = Some(text);
                        } else {
                            held_clip = None;
                            clip_sent = send_clip(&mut ws, &text).await.ok();
                        }
                    }
                    HostEvent::ClipboardHistoryChanged if settings.enabled(Clipboard) && clip_history_sub && !state.backend.is_locked() => {
                        let _ = ws.send(Message::Text(clip_history_changed_msg().to_string().into())).await;
                    }
                    _ => {}
                }
            }
            frame = ws.next() => {
                let Some(frame) = frame else { break };
                answer_by = None;
                match frame? {
                    Message::Binary(bytes) => {
                        let Some(mut f) = incoming.take() else { continue };
                        let id = f.upload.id;
                        f.received += bytes.len() as u64;
                        let reply = if state.backend.is_locked() {
                            err_msg(id, CmdErr::Locked)
                        } else if f.received > f.upload.expected_size || f.file.write_all(&bytes).is_err() {
                            err_msg(id, CmdErr::Write)
                        } else if f.received < f.upload.expected_size {
                            incoming = Some(f);
                            continue;
                        } else {
                            drop(f.file);
                            match share_jobs.try_send(SlowJob::Finish(f.upload, Instant::now())) {
                                Ok(()) => continue,
                                Err(_) => err_msg(id, CmdErr::Timeout),
                            }
                        };
                        ws.send(Message::Text(reply.to_string().into())).await?;
                    }
                    Message::Text(txt) => {
                        let Ok(v) = serde_json::from_str::<Value>(&txt) else { continue };
                        match v.get("t").and_then(Value::as_str).unwrap_or("") {
                            "ping" => {
                                let id = v.get("id").and_then(Value::as_i64).unwrap_or(0);
                                let _ = ws.send(Message::Text(json!({"t":"pong","id":id}).to_string().into())).await;
                            }
                            "quiet" => {
                                let was_quiet = quiet;
                                quiet = v.get("on").and_then(Value::as_bool).unwrap_or(false);
                                session.set_quiet(quiet);
                                if was_quiet && !quiet {
                                    let locked = state.backend.is_locked();
                                    let _ = ws.send(Message::Text(state_msg(locked).to_string().into())).await;
                                    if let Some(text) = held_clip.take_if(|_| !locked) {
                                        clip_sent = send_clip(&mut ws, &text).await.ok();
                                    }
                                    if !settings.enabled(Audio) { continue; }
                                    if let Some(audio) = state.backend.audio_state() {
                                        let _ = ws.send(Message::Text(audio_msg(&audio).to_string().into())).await;
                                    }
                                }
                            }
                            "unpair" => {
                                state.unpair(&authed_peer_id)?;
                                break;
                            }
                            "file" => {
                                incoming = None;
                                let id = v.get("id").and_then(Value::as_i64).unwrap_or(0);
                                let size = v.get("size").and_then(Value::as_u64).unwrap_or(0);
                                let name = v.get("name").and_then(Value::as_str).unwrap_or("file");
                                let purpose = v.get("purpose").and_then(Value::as_str).unwrap_or("share");
                                let target = v.get("target").and_then(Value::as_str).unwrap_or("downloads");
                                if !settings.enabled(Sharing) || !matches!(purpose, "share" | "wallpaper") {
                                    let code = if settings.enabled(Sharing) { CmdErr::Unsupported } else { CmdErr::Disabled };
                                    ws.send(Message::Text(err_msg(id, code).to_string().into())).await?;
                                    continue;
                                }
                                // The same file again: it comes on the link, the lane couldn't be had.
                                lane_files.retain(|f| f.id != id && f.open());
                                let want_lane = v.get("lane").and_then(Value::as_bool).unwrap_or(false);
                                if state.backend.is_locked() {
                                    let _ = ws.send(Message::Text(err_msg(id, CmdErr::Locked).to_string().into())).await;
                                    continue;
                                }
                                if size == 0 {
                                    let _ = ws.send(Message::Text(err_msg(id, CmdErr::BadArg).to_string().into())).await;
                                    continue;
                                }
                                let max_size = if want_lane { MAX_LANE_FILE_BYTES } else { MAX_WS_FILE_BYTES };
                                if size > max_size {
                                    let _ = ws.send(Message::Text(err_msg(id, CmdErr::TooLarge).to_string().into())).await;
                                    continue;
                                }
                                let inc_dir = state.identity.state_dir.join("incoming");
                                let _ = fs::create_dir_all(&inc_dir);
                                let upload = Upload {
                                    id, name: name.to_string(), purpose: purpose.to_string(),
                                    target: target.to_string(), expected_size: size,
                                    part_path: inc_dir.join(format!("{}.part", random_hex(16))),
                                };
                                if want_lane {
                                    let reply = match state.lanes.arm_upload(upload, lane_done_tx.clone()) {
                                        Some((token, file)) => {
                                            lane_files.push(file);
                                            json!({"t":"lane","id":id,"token":token})
                                        }
                                        None => err_msg(id, CmdErr::Write),
                                    };
                                    ws.send(Message::Text(reply.to_string().into())).await?;
                                } else if let Ok(file) = File::create_new(&upload.part_path) {
                                    incoming = Some(IncomingFile { file, upload, received: 0 });
                                } else {
                                    ws.send(Message::Text(err_msg(id, CmdErr::Write).to_string().into())).await?;
                                }
                            }
                            "sub" if settings.enabled(Clipboard) => {
                                if v.get("what").and_then(Value::as_str) == Some("clipHistory") {
                                    clip_history_sub = v.get("on").and_then(Value::as_bool).unwrap_or(false);
                                }
                            }
                            "unsub" => {
                                if v.get("what").and_then(Value::as_str) == Some("clipHistory") {
                                    clip_history_sub = false;
                                }
                            }
                            "get" if !settings.enabled(Clipboard) && v["what"] == "clipHistory" => {
                                ws.send(Message::Text(json!({"t":"clipHistory","err":"disabled"}).to_string().into())).await?;
                            }
                            "get" => {
                                if v.get("what").and_then(Value::as_str) == Some("clipHistory") {
                                    if state.backend.is_locked() {
                                        let _ = ws.send(Message::Text(json!({"t":"clipHistory","err":"locked"}).to_string().into())).await;
                                    } else {
                                        let offset = v.get("offset").and_then(Value::as_u64).unwrap_or(0) as usize;
                                        let limit = v.get("limit").and_then(Value::as_u64).unwrap_or(50).min(100) as usize;
                                        let (total, list) = state.backend.clipboard_history(offset, limit);
                                        let _ = ws.send(Message::Text(clip_history_msg(offset, total, &list).to_string().into())).await;
                                    }
                                }
                            }
                            "cmd" => {
                                let id = v.get("id").and_then(Value::as_i64).unwrap_or(0);
                                let action = v.get("a").and_then(Value::as_str).unwrap_or("");
                                let arg = v.get("arg");
                                if !settings.allows_command(action) {
                                    ws.send(Message::Text(err_msg(id, CmdErr::Disabled).to_string().into())).await?;
                                    continue;
                                }
                                let queue = match action {
                                    "volume" | "mute" | "default" => Some(&audio_jobs),
                                    "pcMedia" => Some(&media_jobs),
                                    "share" => Some(&share_jobs),
                                    _ => None,
                                };
                                if let Some(queue) = queue {
                                    if state.backend.is_locked() {
                                        ws.send(Message::Text(err_msg(id, CmdErr::Locked).to_string().into())).await?;
                                    } else if queue.try_send(SlowJob::Command(v, Instant::now())).is_err() {
                                        ws.send(Message::Text(err_msg(id, CmdErr::Timeout).to_string().into())).await?;
                                    }
                                    continue;
                                }
                                if action == "clipPull" {
                                    if state.backend.is_locked() {
                                        let _ = ws.send(Message::Text(err_msg(id, CmdErr::Locked).to_string().into())).await;
                                    } else if let Some(cid) = arg.and_then(Value::as_str) {
                                        if let Some(text) = state.backend.clipboard_history_item(cid) {
                                            let _ = ws.send(Message::Text(clip_text_msg(&text).to_string().into())).await;
                                            let _ = ws.send(Message::Text(ok_msg(id).to_string().into())).await;
                                        } else {
                                            let _ = ws.send(Message::Text(err_msg(id, CmdErr::NotFound).to_string().into())).await;
                                        }
                                    } else {
                                        let _ = ws.send(Message::Text(err_msg(id, CmdErr::BadArg).to_string().into())).await;
                                    }
                                    continue;
                                }
                                let res = handle_cmd(state.backend.as_ref(), action, arg);
                                if let (Ok(()), "clip", Some(text)) = (res, action, arg.and_then(|a| a["text"].as_str())) {
                                    // The phone's own copy doesn't go back to it.
                                    state.has_clip(&authed_peer_id, sha256_hex(text));
                                    held_clip = None;
                                    clip_sent = None;
                                }
                                let reply = match res {
                                    Ok(()) => ok_msg(id),
                                    Err(e) => err_msg(id, e),
                                };
                                ws.send(Message::Text(reply.to_string().into())).await?;

                                if action == "lock" {
                                    let _ = state.events.send(HostEvent::LockChanged(state.backend.is_locked()));
                                } else if matches!(action, "clip" | "clipCopyPc") {
                                    let _ = state.events.send(HostEvent::ClipboardHistoryChanged);
                                }
                            }
                            "notif" | "notifs" | "notifGone" | "live" | "liveGone"
                            | "status" | "media" | "mediaGone" => session.update(&v),
                            "pad" if settings.enabled(Remote) && !state.backend.is_locked() => {
                                if let Some(a) = v.get("a").and_then(Value::as_str) {
                                    match a {
                                        "start" => {
                                            let w = v.get("w").and_then(Value::as_f64).unwrap_or(100.0) as f32;
                                            let h = v.get("h").and_then(Value::as_f64).unwrap_or(60.0) as f32;
                                            pad.reset(w, h);
                                        }
                                        "stop" => {
                                            pad.reset(100.0, 60.0);
                                            buttons.release();
                                        }
                                        _ => {}
                                    }
                                } else if let Some(btn) = v.get("btn").and_then(Value::as_str) {
                                    let down = v.get("down").and_then(Value::as_bool).unwrap_or(false);
                                    buttons.set(btn, down);
                                    pad.dragging |= pad.since.is_some() && !buttons.held.is_empty();
                                } else if let Some(arr) = v.get("f").and_then(Value::as_array) {
                                    let fingers: Vec<(u64, f32, f32)> = arr
                                        .iter()
                                        .filter_map(|item| {
                                            let f = item.as_array()?;
                                            if f.len() < 3 { return None; }
                                            Some((
                                                f[0].as_u64()?,
                                                f[1].as_f64()? as f32,
                                                f[2].as_f64()? as f32,
                                            ))
                                        })
                                        .collect();
                                    // Queued frames can arrive together after a long press.
                                    let time = v["ts"].as_u64().map(Duration::from_millis)
                                        .unwrap_or_else(|| pad_clock.elapsed());
                                    pad.dragging |= !buttons.held.is_empty();
                                    pad.update(fingers, time, state.backend.as_ref());
                                }
                            }
                            "kbd" if settings.enabled(Remote) && !state.backend.is_locked() => {
                                if let Some(text) = v.get("text").and_then(Value::as_str) {
                                    state.backend.kbd_text(text);
                                } else if let Some(key) = v.get("key").and_then(Value::as_str) {
                                    let mods: Vec<String> = v
                                        .get("mods")
                                        .and_then(Value::as_array)
                                        .map(|a| {
                                            a.iter()
                                                .filter_map(Value::as_str)
                                                .map(ToString::to_string)
                                                .collect()
                                        })
                                        .unwrap_or_default();
                                    state.backend.kbd_key(key, &mods);
                                }
                            }
                            "present" if settings.enabled(Remote) && !state.backend.is_locked() => {
                                if v["a"] == "start" {
                                    let aspect = state.backend.monitors().first()
                                        .map(|m| m.w as f64 / m.h.max(1) as f64).unwrap_or(16.0 / 9.0);
                                    let reply = json!({"t":"present","aspect":aspect});
                                    ws.send(Message::Text(reply.to_string().into())).await?;
                                } else if let Some(key) = v["key"].as_str() {
                                    state.backend.kbd_key(key, &[]);
                                }
                            }
                            "screen" => {
                                let action = v["a"].as_str().unwrap_or("");
                                let reply = if action == "stop" {
                                    state.screens.stop(Some(session.number), false);
                                    state.changed();
                                    continue;
                                } else if !settings.enabled(Mirror) {
                                    json!({"t":"screen","err":"disabled"})
                                } else if state.backend.is_locked() {
                                    json!({"t":"screen","err":"locked"})
                                } else if action == "monitors" {
                                    let list: Vec<Value> = state.backend.monitors().into_iter()
                                        .map(|m| json!({"name":m.name,"w":m.w,"h":m.h,"focused":m.focused}))
                                        .collect();
                                    json!({"t":"screen","monitors":list})
                                } else if action == "start" && v["mode"] == "mirror" {
                                    let Some(control) = session.commands() else { break };
                                    if let Some(monitor) = state.backend.monitors().first() {
                                        state.screens.start(session.number, monitor, &v, control)
                                    } else {
                                        json!({"t":"screen","err":"encoder"})
                                    }
                                } else if action == "start" {
                                    json!({"t":"screen","err":"disabled"})
                                } else {
                                    continue;
                                };
                                ws.send(Message::Text(reply.to_string().into())).await?;
                            }
                            "wakeFor" if settings.enabled(Power) => {
                                let id = v.get("id").and_then(Value::as_i64);
                                let mut any_sent = false;
                                if let Some(arr) = v.get("targets").and_then(Value::as_array) {
                                    for t in arr {
                                        let Some(mac) = t.get("mac").and_then(Value::as_str) else { continue };
                                        let bcast = t.get("broadcast").and_then(Value::as_str);
                                        if send_wol(mac, bcast).await {
                                            any_sent = true;
                                        }
                                    }
                                }
                                if let Some(req_id) = id {
                                    let status = if any_sent { "sent" } else { "failed" };
                                    let _ = ws
                                        .send(Message::Text(
                                            json!({"t":"wakeResult","id":req_id,"status":status})
                                                .to_string()
                                                .into(),
                                        ))
                                        .await;
                                }
                            }
                            _ => {}
                        }
                    }
                    Message::Ping(p) => {
                        let _ = ws.send(Message::Pong(p)).await;
                    }
                    Message::Pong(hash) => {
                        if let Some(hash) = clip_sent.take_if(|sent| sent.as_bytes() == &hash[..]) {
                            state.has_clip(&authed_peer_id, hash);
                        }
                    }
                    Message::Close(_) => break,
                    _ => {}
                }
            }
            _ = async { tokio::time::sleep_until(answer_by.unwrap()).await }, if answer_by.is_some() => {
                lost = true;
                break;
            }
        }
    }

    drop(session);
    if lost {
        state.beacon.lost.notify_one();
    }
    Ok(())
}

fn handle_cmd(
    backend: &dyn PlatformBackend,
    action: &str,
    arg: Option<&Value>,
) -> Result<(), CmdErr> {
    if backend.is_locked() && action != "lock" {
        return Err(CmdErr::Locked);
    }
    match action {
        "lock" => backend.lock_screen(),
        "power" => match arg.and_then(Value::as_str) {
            Some("poweroff") => backend.power_off(),
            Some("reboot") => backend.reboot(),
            _ => Err(CmdErr::BadArg),
        },
        "volume" => {
            let obj = arg.and_then(Value::as_object).ok_or(CmdErr::BadArg)?;
            let id = obj
                .get("id")
                .and_then(Value::as_i64)
                .ok_or(CmdErr::BadArg)? as i32;
            let vol = obj
                .get("vol")
                .and_then(Value::as_f64)
                .ok_or(CmdErr::BadArg)? as f32;
            backend.set_volume(id, vol.clamp(0.0, 1.0))
        }
        "mute" => {
            let obj = arg.and_then(Value::as_object).ok_or(CmdErr::BadArg)?;
            let id = obj
                .get("id")
                .and_then(Value::as_i64)
                .ok_or(CmdErr::BadArg)? as i32;
            let mute = obj
                .get("mute")
                .and_then(Value::as_bool)
                .ok_or(CmdErr::BadArg)?;
            backend.set_mute(id, mute)
        }
        "default" => {
            let id = arg.and_then(Value::as_i64).ok_or(CmdErr::BadArg)? as i32;
            backend.set_default_audio_device(id)
        }
        "pcMedia" => {
            let obj = arg.and_then(Value::as_object).ok_or(CmdErr::BadArg)?;
            let op = obj.get("a").and_then(Value::as_str).ok_or(CmdErr::BadArg)?;
            let value = obj.get("value").and_then(Value::as_i64);
            backend.media_command(op, value)
        }
        "clip" => {
            let text = arg
                .and_then(Value::as_object)
                .and_then(|o| o.get("text"))
                .and_then(Value::as_str)
                .ok_or(CmdErr::BadArg)?;
            backend.set_clipboard_text(text)
        }
        "clipCopyPc" => {
            let cid = arg.and_then(Value::as_str).ok_or(CmdErr::BadArg)?;
            let text = backend
                .clipboard_history_item(cid)
                .ok_or(CmdErr::NotFound)?;
            backend.set_clipboard_text(&text)
        }
        "share" => {
            let obj = arg.and_then(Value::as_object).ok_or(CmdErr::BadArg)?;
            let to = obj
                .get("to")
                .and_then(Value::as_str)
                .ok_or(CmdErr::BadArg)?;
            let text = obj
                .get("text")
                .and_then(Value::as_str)
                .ok_or(CmdErr::BadArg)?;
            match to {
                "browser" => backend.open_url(text),
                _ => Err(CmdErr::Unsupported),
            }
        }
        _ => Err(CmdErr::UnknownAction),
    }
}

#[cfg(test)]
mod pad_tests {
    use super::*;
    use crate::backend::StubBackend;

    /// One finger, 125 frames a second, `mm` to the right in `ms`.
    fn slide(mm: f32, ms: u64) -> Vec<String> {
        let backend = StubBackend::new();
        let start = Duration::ZERO;
        let mut pad = PadTracker::default();
        pad.reset(100.0, 60.0);
        for t in (0..=ms).step_by(8) {
            let x = 0.2 + mm / 100.0 * t as f32 / ms as f32;
            pad.update(
                vec![(0, x, 0.5)],
                start + Duration::from_millis(t),
                &backend,
            );
        }
        pad.update(vec![], start + Duration::from_millis(ms), &backend);
        let input = std::mem::take(&mut *backend.input.lock().unwrap());
        input
    }

    fn moved(input: &[String]) -> f32 {
        input
            .iter()
            .filter_map(|i| {
                i.strip_prefix("move ")?
                    .split(' ')
                    .next()?
                    .parse::<f32>()
                    .ok()
            })
            .sum()
    }

    #[test]
    fn slow_and_fast_movement_reach_the_cursor_in_full() {
        for (mm, ms) in [(2.0, 1000), (4.0, 1000), (10.0, 1000), (30.0, 400)] {
            let input = slide(mm, ms);
            assert!((moved(&input) - mm * PAD_SPEED).abs() <= 1.0, "{mm} mm");
            assert!(!input.iter().any(|i| i.starts_with("button")));
        }
    }

    #[test]
    fn a_tap_may_tremble_but_a_long_press_is_no_click() {
        let click = ["button left true", "button left false"];
        assert_eq!(slide(0.0, 80), click);
        assert_eq!(slide(0.4, 120), click);
        assert!(slide(0.0, 600).is_empty());
    }

    #[test]
    fn a_short_slide_clicks_or_moves_but_never_both() {
        let click = ["button left true", "button left false"];
        for mm in [0.6, 1.0, 1.4] {
            assert_eq!(slide(mm, 120), click, "{mm} mm");
        }
        for (mm, ms) in [(1.8, 120), (1.0, 600)] {
            let input = slide(mm, ms);
            assert!((moved(&input) - mm * PAD_SPEED).abs() <= 1.0, "{mm} mm");
            assert!(!input.iter().any(|i| i.starts_with("button")));
        }
    }

    #[test]
    fn two_fingers_tap_right_and_scroll() {
        let backend = StubBackend::new();
        let start = Duration::ZERO;
        let mut pad = PadTracker::default();
        pad.reset(100.0, 60.0);
        pad.update(vec![(0, 0.4, 0.5)], start, &backend);
        pad.update(vec![(0, 0.4, 0.5), (1, 0.6, 0.5)], start, &backend);
        pad.update(vec![(1, 0.6, 0.5)], start, &backend);
        pad.update(vec![], start, &backend);
        for i in 0..=100 {
            let y = 0.2 + i as f32 * 0.001;
            pad.update(vec![(0, 0.4, y), (1, 0.6, y)], start, &backend);
        }
        let input = backend.input.lock().unwrap();
        assert_eq!(input[..2], ["button right true", "button right false"]);
        let scrolled: f32 = input[2..]
            .iter()
            .map(|i| i.strip_prefix("scroll 0 ").unwrap().parse::<f32>().unwrap())
            .sum();
        assert!(
            (scrolled + 6.0 * PAD_SPEED * 2.0).abs() <= 2.0,
            "{scrolled}"
        );
    }

    #[test]
    fn a_held_button_is_released_with_the_connection() {
        let backend = Arc::new(StubBackend::new());
        let mut buttons = PadButtons {
            backend: backend.clone(),
            held: Vec::new(),
        };
        buttons.set("left", true);
        buttons.set("right", true);
        buttons.set("right", false);
        drop(buttons);
        assert_eq!(
            backend.input.lock().unwrap().last().unwrap(),
            "button left false"
        );
    }
}

#[cfg(test)]
mod e2e_tests {
    use super::*;
    use crate::backend::StubBackend;
    use ring::digest::{digest, SHA256};
    use rustls::client::danger::{HandshakeSignatureValid, ServerCertVerified, ServerCertVerifier};
    use rustls::pki_types::{CertificateDer, ServerName, UnixTime};
    use rustls::{ClientConfig, DigitallySignedStruct, SignatureScheme};
    use tokio::io::{AsyncReadExt, AsyncWriteExt};
    use tokio_rustls::TlsConnector;

    #[derive(Debug)]
    struct PinnedFpVerifier(String);

    impl ServerCertVerifier for PinnedFpVerifier {
        fn verify_server_cert(
            &self,
            end_entity: &CertificateDer<'_>,
            _intermediates: &[CertificateDer<'_>],
            _server_name: &ServerName<'_>,
            _ocsp_response: &[u8],
            _now: UnixTime,
        ) -> Result<ServerCertVerified, rustls::Error> {
            let got = hex::encode(digest(&SHA256, end_entity.as_ref()).as_ref());
            if got == self.0 {
                Ok(ServerCertVerified::assertion())
            } else {
                Err(rustls::Error::General("fingerprint mismatch".into()))
            }
        }

        fn verify_tls12_signature(
            &self,
            _message: &[u8],
            _cert: &CertificateDer<'_>,
            _dss: &DigitallySignedStruct,
        ) -> Result<HandshakeSignatureValid, rustls::Error> {
            Ok(HandshakeSignatureValid::assertion())
        }

        fn verify_tls13_signature(
            &self,
            _message: &[u8],
            _cert: &CertificateDer<'_>,
            _dss: &DigitallySignedStruct,
        ) -> Result<HandshakeSignatureValid, rustls::Error> {
            Ok(HandshakeSignatureValid::assertion())
        }

        fn supported_verify_schemes(&self) -> Vec<SignatureScheme> {
            vec![
                SignatureScheme::ECDSA_NISTP256_SHA256,
                SignatureScheme::ECDSA_NISTP384_SHA384,
                SignatureScheme::RSA_PSS_SHA256,
                SignatureScheme::ED25519,
            ]
        }
    }

    #[tokio::test]
    async fn a_phone_that_went_away_hears_that_the_pc_is_back() {
        let dir = std::env::temp_dir().join(format!("ii-win-back-{}", random_hex(6)));
        let identity = Identity::load_or_create(&dir).unwrap();
        let fp = identity.fingerprint.clone();
        let connector = tls_connector(&fp);
        let listener = TcpListener::bind("127.0.0.1:0").await.unwrap();
        let tcp_port = listener.local_addr().unwrap().port();
        // Both phones listen for the PC on the link's port, at their own address.
        let phones = tokio::net::UdpSocket::bind("127.0.0.1:0").await.unwrap();
        let port = phones.local_addr().unwrap().port();
        let state =
            ServerState::new("PC".into(), port, identity, Arc::new(StubBackend::new())).unwrap();
        let server = tokio::spawn({
            let state = state.clone();
            async move {
                let _ = run_server_on(listener, state).await;
            }
        });
        let mut sockets = Vec::new();
        let mut ids = Vec::new();
        for name in ["Asleep", "Awake"] {
            let uri = state.open_pairing();
            let secret = uri.split("&s=").nth(1).unwrap().split('&').next().unwrap();
            let tcp = TcpStream::connect(("127.0.0.1", tcp_port)).await.unwrap();
            let host = ServerName::try_from("localhost").unwrap();
            let tls = connector.connect(host, tcp).await.unwrap();
            let url = format!("wss://127.0.0.1:{tcp_port}/iilink/1");
            let (mut ws, _) = tokio_tungstenite::client_async(url, tls).await.unwrap();
            let pair = json!({"t":"pair","secret":secret,"name":name});
            ws.send(Message::Text(pair.to_string().into()))
                .await
                .unwrap();
            ids.push(next_json(&mut ws).await["id"].as_str().unwrap().to_string());
            sockets.push(ws);
        }
        // Reading is what answers the PC's pings.
        let mut awake = sockets.pop().unwrap();
        let reader = tokio::spawn(async move { while awake.next().await.is_some() {} });

        let sender = tokio::spawn({
            let state = state.clone();
            async move {
                let sock = tokio::net::UdpSocket::bind("0.0.0.0:0").await.unwrap();
                crate::discovery::announce(&sock, &state).await
            }
        });
        let mut buf = [0u8; 512];
        let quiet =
            tokio::time::timeout(Duration::from_millis(500), phones.recv_from(&mut buf)).await;
        assert!(quiet.is_err(), "both phones are connected");

        state.beacon.check.send_replace(());
        let (n, _) = tokio::time::timeout(Duration::from_secs(10), phones.recv_from(&mut buf))
            .await
            .unwrap()
            .unwrap();
        let text = std::str::from_utf8(&buf[..n]).unwrap();
        let hello: Value = serde_json::from_str(text.strip_prefix("iilink!").unwrap()).unwrap();
        assert_eq!((&hello["fp"], &hello["port"]), (&json!(fp), &json!(port)));
        assert!(!state.devices.connected(&ids[0]));
        assert!(state.devices.connected(&ids[1]));

        // Another network with the same addresses: only the system's word tells it apart.
        while phones.try_recv_from(&mut buf).is_ok() {}
        let mut asked = state.beacon.check.subscribe();
        state.beacon.moved.notify_one();
        tokio::time::timeout(Duration::from_secs(1), async {
            asked.changed().await.unwrap();
            phones.recv_from(&mut buf).await.unwrap();
        })
        .await
        .unwrap();
        assert!(state.devices.connected(&ids[1]));

        // The address is there for the next start, and goes with the phone.
        let saved = || fs::read_to_string(dir.join("addresses.json")).unwrap();
        assert!(saved().contains(&ids[0]));
        state.unpair(&ids[0]).unwrap();
        assert!(!saved().contains(&ids[0]));

        for task in [server, reader, sender] {
            task.abort();
        }
        let _ = fs::remove_dir_all(&dir);
    }

    fn tls_connector(fp: &str) -> TlsConnector {
        #[allow(deprecated)]
        let provider = Arc::new(rustls::crypto::ring::default_provider());
        let cfg = ClientConfig::builder_with_provider(provider)
            .with_safe_default_protocol_versions()
            .unwrap()
            .dangerous()
            .with_custom_certificate_verifier(Arc::new(PinnedFpVerifier(fp.to_string())))
            .with_no_client_auth();
        TlsConnector::from(Arc::new(cfg))
    }

    async fn next_json<S>(ws: &mut S) -> Value
    where
        S: StreamExt<Item = Result<Message, tokio_tungstenite::tungstenite::Error>> + Unpin,
    {
        loop {
            let msg = ws.next().await.expect("ws open").expect("valid frame");
            if let Message::Text(txt) = msg {
                return serde_json::from_str(&txt).expect("valid json");
            }
        }
    }

    #[tokio::test]
    async fn copies_wait_for_the_screen_and_for_a_reconnect() {
        let dir = std::env::temp_dir().join(format!("ii-win-clip-{}", random_hex(6)));
        let identity = Identity::load_or_create(&dir).unwrap();
        let connector = tls_connector(&identity.fingerprint);
        let listener = TcpListener::bind("127.0.0.1:0").await.unwrap();
        let port = listener.local_addr().unwrap().port();
        let backend = Arc::new(StubBackend::new());
        let state = ServerState::new("PC".into(), port, identity, backend.clone()).unwrap();
        let uri = state.open_pairing();
        let secret = uri.split("&s=").nth(1).unwrap().split('&').next().unwrap();
        let server = tokio::spawn({
            let state = state.clone();
            async move {
                let _ = run_server_on(listener, state).await;
            }
        });
        let connect = |first: Value| {
            let connector = connector.clone();
            async move {
                let tcp = TcpStream::connect(("127.0.0.1", port)).await.unwrap();
                let name = ServerName::try_from("localhost").unwrap();
                let tls = connector.connect(name, tcp).await.unwrap();
                let url = format!("wss://127.0.0.1:{port}/iilink/1");
                let (mut ws, _) = tokio_tungstenite::client_async(url, tls).await.unwrap();
                ws.send(Message::Text(first.to_string().into()))
                    .await
                    .unwrap();
                let welcome = next_json(&mut ws).await;
                for t in ["hello", "state", "audio", "pcMedia"] {
                    assert_eq!(next_json(&mut ws).await["t"], t);
                }
                (ws, welcome)
            }
        };
        macro_rules! ask {
            ($ws:expr, $msg:tt) => {
                $ws.send(Message::Text(json!($msg).to_string().into()))
                    .await
                    .unwrap()
            };
        }
        // The answer to a ping shows that nothing else came before it.
        macro_rules! nothing_else {
            ($ws:expr) => {
                ask!($ws, {"t":"ping","id":1});
                assert_eq!(next_json(&mut $ws).await["t"], "pong");
            };
        }
        let copy = |text: &str| {
            *backend.copied.lock().unwrap() = Some(text.to_string());
            let _ = state.events.send(HostEvent::ClipboardText(text.into()));
        };

        let (mut ws, paired) = connect(json!({"t":"pair","secret":secret,"name":"Phone"})).await;
        ask!(ws, {"t":"quiet","on":true});
        nothing_else!(ws);
        copy("one");
        copy("two");
        nothing_else!(ws);
        ask!(ws, {"t":"quiet","on":false});
        assert_eq!(next_json(&mut ws).await["t"], "state");
        assert_eq!(next_json(&mut ws).await["text"], "two");
        assert_eq!(next_json(&mut ws).await["t"], "audio");
        nothing_else!(ws);

        // Only a copy the phone hasn't had comes with a new connection.
        let auth = json!({"t":"auth","id":paired["id"],"token":paired["token"]});
        let (mut ws, _) = connect(auth.clone()).await;
        nothing_else!(ws);
        copy("three");
        assert_eq!(next_json(&mut ws).await["text"], "three");
        nothing_else!(ws);
        *backend.copied.lock().unwrap() = Some("away".into());
        let (mut ws, _) = connect(auth.clone()).await;
        assert_eq!(next_json(&mut ws).await["text"], "away");

        // What went out on a connection that was already dead comes again.
        nothing_else!(ws);
        copy("lost");
        tokio::time::sleep(Duration::from_millis(200)).await;
        drop(ws);
        let (mut ws, _) = connect(auth.clone()).await;
        let again = tokio::time::timeout(Duration::from_secs(5), next_json(&mut ws)).await;
        assert_eq!(again.unwrap()["text"], "lost");

        // Nor does the phone get its own text back.
        ask!(ws, {"t":"cmd","id":7,"a":"clip","arg":{"text":"mine"}});
        assert_eq!(next_json(&mut ws).await["t"], "ok");
        *backend.copied.lock().unwrap() = Some("mine".into());
        let (mut ws, _) = connect(auth).await;
        nothing_else!(ws);

        server.abort();
        let _ = fs::remove_dir_all(&dir);
    }

    #[tokio::test]
    async fn full_iilink_windows_lifecycle_and_fast_lane() {
        let dir = std::env::temp_dir().join(format!("ii-win-e2e-{}", random_hex(6)));
        let identity = Identity::load_or_create(&dir).unwrap();
        let fp = identity.fingerprint.clone();
        let listener = TcpListener::bind("127.0.0.1:0").await.unwrap();
        let port = listener.local_addr().unwrap().port();
        let backend = Arc::new(StubBackend::new());
        let state = ServerState::new("Win11-Test".into(), port, identity, backend.clone()).unwrap();
        let pair_uri = state.open_pairing();
        let secret = pair_uri
            .split("&s=")
            .nth(1)
            .unwrap()
            .split('&')
            .next()
            .unwrap()
            .to_string();

        let srv_state = state.clone();
        let srv_task = tokio::spawn(async move {
            let _ = run_server_on(listener, srv_state).await;
        });

        // 1. Connect over TLS with SHA-256 fingerprint pinning and pair.
        let connector = tls_connector(&fp);
        let tcp = TcpStream::connect(("127.0.0.1", port)).await.unwrap();
        let tls = connector
            .connect(ServerName::try_from("localhost").unwrap(), tcp)
            .await
            .unwrap();
        let (mut ws, _) =
            tokio_tungstenite::client_async(format!("wss://127.0.0.1:{port}/iilink/1"), tls)
                .await
                .unwrap();

        ws.send(Message::Text(
            json!({"t":"pair","secret":secret,"name":"Galaxy S23","model":"SM-S911B"})
                .to_string()
                .into(),
        ))
        .await
        .unwrap();

        let paired = next_json(&mut ws).await;
        assert_eq!(paired["t"], "paired");
        let dev_id = paired["id"].as_str().unwrap().to_string();
        let token = paired["token"].as_str().unwrap().to_string();

        // 2. Verify Windows `hello` contract.
        let hello = next_json(&mut ws).await;
        assert_eq!(hello["t"], "hello");
        assert_eq!(hello["os"], "windows");
        assert_eq!(hello["host"], "ii-windows");
        let caps: Vec<&str> = hello["caps"]
            .as_array()
            .unwrap()
            .iter()
            .filter_map(Value::as_str)
            .collect();
        assert!(caps.contains(&"screenMirror"));
        assert!(!caps.contains(&"screenExtend"));
        assert!(caps.contains(&"fileLane"));
        assert!(caps.contains(&"fileLaneUdp"));
        assert!(caps.contains(&"clipHistory"));

        // Consume initial state / audio / pcMedia snapshots.
        assert_eq!(next_json(&mut ws).await["t"], "state");
        assert_eq!(next_json(&mut ws).await["t"], "audio");
        assert_eq!(next_json(&mut ws).await["t"], "pcMedia");

        // 3. Test Screen Mirror vs Extend gating.
        ws.send(Message::Text(
            json!({"t":"screen","a":"start","mode":"extend"})
                .to_string()
                .into(),
        ))
        .await
        .unwrap();
        let ext_res = next_json(&mut ws).await;
        assert_eq!(ext_res["err"], "disabled");

        ws.send(Message::Text(
            json!({"t":"screen","a":"start","mode":"mirror","transport":"auto","fps":60,"bitrate":8,"res":0.5})
                .to_string()
                .into(),
        ))
        .await
        .unwrap();
        let mir_res = next_json(&mut ws).await;
        assert_eq!(mir_res["state"], "ready");
        assert_eq!(mir_res["transport"], "wifi");
        assert_eq!(mir_res["mode"], "mirror");
        assert!(!mir_res["token"].as_str().unwrap().is_empty());

        // Follow the same side socket path as ScreenSocket.kt. The test backend
        // only supplies a synthetic BGRA surface, even on a Windows runner.
        let tcp = TcpStream::connect(("127.0.0.1", port)).await.unwrap();
        let tls = connector
            .connect(ServerName::try_from("localhost").unwrap(), tcp)
            .await
            .unwrap();
        let (mut video, _) =
            tokio_tungstenite::client_async(format!("wss://127.0.0.1:{port}/iilink/1/screen"), tls)
                .await
                .unwrap();
        video
            .send(Message::Text(
                json!({"t":"hello","token":mir_res["token"]})
                    .to_string()
                    .into(),
            ))
            .await
            .unwrap();
        tokio::time::timeout(Duration::from_secs(15), async {
            assert_eq!(next_json(&mut video).await["t"], "encoder");
            let mut decoder = openh264::decoder::Decoder::new().unwrap();
            for expected in [0u8, 2] {
                let Message::Binary(data) = video.next().await.unwrap().unwrap() else {
                    panic!("video frame")
                };
                assert_eq!(data[0], expected);
                let decoded = decoder.decode(&data[9..]).unwrap();
                if expected == 2 {
                    use openh264::formats::YUVSource;
                    assert_eq!(decoded.unwrap().dimensions(), (960, 540));
                }
            }
        })
        .await
        .expect("mirror startup");
        assert!(state.screens.active_owner().is_some());
        state.set_feature(Mirror, false).unwrap();
        assert!(state.screens.active_owner().is_none());
        assert_eq!(next_json(&mut ws).await["state"], "stopped");
        let updated = next_json(&mut ws).await;
        assert!(!updated["caps"]
            .as_array()
            .unwrap()
            .contains(&json!("screen")));
        ws.send(Message::Text(
            json!({"t":"screen","a":"start","mode":"mirror"})
                .to_string()
                .into(),
        ))
        .await
        .unwrap();
        assert_eq!(next_json(&mut ws).await["err"], "disabled");
        assert!(!Settings::load(&dir).unwrap().enabled(Mirror));
        drop(video);

        // 4. Test Fast Lane IIL1 file upload.
        let payload = b"hello fast lane windows 11";
        ws.send(Message::Text(
            json!({"t":"file","id":42,"name":"test.txt","size":payload.len(),"purpose":"share","target":"downloads","lane":true})
                .to_string()
                .into(),
        ))
        .await
        .unwrap();
        let lane_offer = next_json(&mut ws).await;
        assert_eq!(lane_offer["t"], "lane");
        let lane_tok_hex = lane_offer["token"].as_str().unwrap();
        let mut lane_tok = [0u8; 32];
        hex::decode_to_slice(lane_tok_hex, &mut lane_tok).unwrap();

        let mut lane_tcp = TcpStream::connect(("127.0.0.1", port)).await.unwrap();
        lane_tcp.write_all(b"IIL1").await.unwrap();
        let mut lane_tls = connector
            .connect(ServerName::try_from("localhost").unwrap(), lane_tcp)
            .await
            .unwrap();
        lane_tls.write_all(&lane_tok).await.unwrap();
        lane_tls.write_all(payload).await.unwrap();
        lane_tls.flush().await.unwrap();
        let mut ack_byte = [9u8; 1];
        lane_tls.read_exact(&mut ack_byte).await.unwrap();
        assert_eq!(ack_byte[0], 0);

        let file_ok = next_json(&mut ws).await;
        assert_eq!(file_ok["t"], "ok");
        assert_eq!(file_ok["id"], 42);
        assert_eq!(*backend.received.lock().unwrap(), payload);

        // 4b. The same over UDP (IIU1), whose datagrams stop half way: the phone sends the
        // rest on the lane, from a point before what the PC already has.
        let chunk = 1200;
        let payload: Vec<u8> = (0..chunk * 10 + 7)
            .map(|i| (i * 7 + i / 256) as u8)
            .collect();
        ws.send(Message::Text(
            json!({"t":"file","id":43,"name":"udp.bin","size":payload.len(),"purpose":"share","target":"downloads","lane":true})
                .to_string()
                .into(),
        ))
        .await
        .unwrap();
        let offer = next_json(&mut ws).await;
        hex::decode_to_slice(offer["token"].as_str().unwrap(), &mut lane_tok).unwrap();
        let mut lane_tcp = TcpStream::connect(("127.0.0.1", port)).await.unwrap();
        lane_tcp.write_all(b"IIU1").await.unwrap();
        let mut lane_tls = connector
            .connect(ServerName::try_from("localhost").unwrap(), lane_tcp)
            .await
            .unwrap();
        lane_tls.write_all(&lane_tok).await.unwrap();
        let socket = std::net::UdpSocket::bind("127.0.0.1:0").unwrap();
        let udp_port = socket.local_addr().unwrap().port();
        lane_tls.write_all(&udp_port.to_be_bytes()).await.unwrap();
        lane_tls.flush().await.unwrap();
        let mut offer = [0u8; crate::lane_udp::OFFER_LEN];
        lane_tls.read_exact(&mut offer).await.unwrap();
        let mut phone = crate::lane_udp::testing::Phone::new(socket, &offer);
        for index in 0..5 {
            let packet = phone.data(&payload, chunk, index);
            phone.socket.send(&packet).unwrap();
        }
        tokio::task::spawn_blocking(move || while phone.answer().is_none_or(|a| a.1 < 5) {})
            .await
            .unwrap();
        let from = chunk * 3;
        lane_tls
            .write_all(&(from as u64).to_be_bytes())
            .await
            .unwrap();
        lane_tls.write_all(&payload[from..]).await.unwrap();
        lane_tls.flush().await.unwrap();
        lane_tls.read_exact(&mut ack_byte).await.unwrap();
        assert_eq!(ack_byte[0], 0);
        let file_ok = next_json(&mut ws).await;
        assert_eq!((&file_ok["t"], &file_ok["id"]), (&json!("ok"), &json!(43)));
        assert_eq!(*backend.received.lock().unwrap(), payload);

        // 4c. A phone that got no UDP socket says port 0 and sends everything on the lane.
        let payload: Vec<u8> = payload.iter().rev().copied().collect();
        ws.send(Message::Text(
            json!({"t":"file","id":44,"name":"udp.bin","size":payload.len(),"purpose":"share","target":"downloads","lane":true})
                .to_string()
                .into(),
        ))
        .await
        .unwrap();
        let offer = next_json(&mut ws).await;
        hex::decode_to_slice(offer["token"].as_str().unwrap(), &mut lane_tok).unwrap();
        let mut lane_tcp = TcpStream::connect(("127.0.0.1", port)).await.unwrap();
        lane_tcp.write_all(b"IIU1").await.unwrap();
        let mut lane_tls = connector
            .connect(ServerName::try_from("localhost").unwrap(), lane_tcp)
            .await
            .unwrap();
        lane_tls.write_all(&lane_tok).await.unwrap();
        lane_tls.write_all(&[0; 2]).await.unwrap();
        lane_tls.flush().await.unwrap();
        let mut offer = [0u8; crate::lane_udp::OFFER_LEN];
        lane_tls.read_exact(&mut offer).await.unwrap();
        lane_tls.write_all(&[0; 8]).await.unwrap();
        lane_tls.write_all(&payload).await.unwrap();
        lane_tls.flush().await.unwrap();
        lane_tls.read_exact(&mut ack_byte).await.unwrap();
        assert_eq!(ack_byte[0], 0);
        assert_eq!(next_json(&mut ws).await, json!({"t":"ok","id":44}));
        assert_eq!(*backend.received.lock().unwrap(), payload);

        // 5. Test bidirectional notification dismiss.
        ws.send(Message::Text(
            json!({"t":"notif","n":{"key":"k1","pkg":"com.test","app":"Test","title":"Hi","text":"Body","time":1}})
                .to_string()
                .into(),
        ))
        .await
        .unwrap();
        tokio::time::sleep(Duration::from_millis(50)).await;
        assert!(state.devices.dismiss(&state, &dev_id, "k1"));
        let notif_act = next_json(&mut ws).await;
        assert_eq!(notif_act["t"], "notifAct");
        assert_eq!(notif_act["a"], "dismiss");
        assert_eq!(notif_act["key"], "k1");

        // 5a. A lane that couldn't be opened: the same file comes on the link instead.
        let mut header = json!({"t":"file","id":44,"name":"fallback.bin","size":4,"purpose":"share","target":"downloads","lane":true});
        ws.send(Message::Text(header.to_string().into()))
            .await
            .unwrap();
        assert_eq!(next_json(&mut ws).await["t"], "lane");
        header["lane"] = json!(false);
        ws.send(Message::Text(header.to_string().into()))
            .await
            .unwrap();
        ws.send(Message::Binary(b"file".to_vec().into()))
            .await
            .unwrap();
        assert_eq!(next_json(&mut ws).await, json!({"t":"ok","id":44}));

        // 5b. Turning sharing off in the middle of a file tells the phone at once.
        ws.send(Message::Text(
            json!({"t":"file","id":43,"name":"big.bin","size":1000,"purpose":"share","target":"downloads","lane":true})
                .to_string()
                .into(),
        ))
        .await
        .unwrap();
        let lane_offer = next_json(&mut ws).await;
        hex::decode_to_slice(lane_offer["token"].as_str().unwrap(), &mut lane_tok).unwrap();
        let mut lane_tcp = TcpStream::connect(("127.0.0.1", port)).await.unwrap();
        lane_tcp.write_all(b"IIL1").await.unwrap();
        let mut lane_tls = connector
            .connect(ServerName::try_from("localhost").unwrap(), lane_tcp)
            .await
            .unwrap();
        lane_tls.write_all(&lane_tok).await.unwrap();
        lane_tls.write_all(b"half").await.unwrap();
        lane_tls.flush().await.unwrap();
        state.set_feature(Sharing, false).unwrap();
        let cut = next_json(&mut ws).await;
        assert_eq!(
            (&cut["t"], &cut["id"], &cut["code"]),
            (&json!("err"), &json!(43), &json!("disabled"))
        );
        assert_eq!(next_json(&mut ws).await["t"], "hello");
        lane_tls.read_exact(&mut ack_byte).await.unwrap();
        assert_eq!(ack_byte[0], 1);

        // 6. Test Lock + locked command rejection.
        ws.send(Message::Text(
            json!({"t":"cmd","id":9,"a":"lock"}).to_string().into(),
        ))
        .await
        .unwrap();
        assert_eq!(next_json(&mut ws).await["t"], "ok");
        let st_locked = next_json(&mut ws).await;
        assert_eq!(st_locked["t"], "state");
        assert_eq!(st_locked["on"][0], "lock");

        ws.send(Message::Text(
            json!({"t":"cmd","id":10,"a":"clip","arg":{"text":"blocked"}})
                .to_string()
                .into(),
        ))
        .await
        .unwrap();
        let blocked = next_json(&mut ws).await;
        assert_eq!(blocked["t"], "err");
        assert_eq!(blocked["code"], "locked");

        // 7. Reconnect with saved token (`auth` -> `authOk`).
        drop(ws);
        let tcp2 = TcpStream::connect(("127.0.0.1", port)).await.unwrap();
        let tls2 = connector
            .connect(ServerName::try_from("localhost").unwrap(), tcp2)
            .await
            .unwrap();
        let (mut ws2, _) =
            tokio_tungstenite::client_async(format!("wss://127.0.0.1:{port}/iilink/1"), tls2)
                .await
                .unwrap();
        ws2.send(Message::Text(
            json!({"t":"auth","id":dev_id,"token":token})
                .to_string()
                .into(),
        ))
        .await
        .unwrap();
        assert_eq!(next_json(&mut ws2).await["t"], "authOk");

        srv_task.abort();
        let _ = fs::remove_dir_all(&dir);
    }

    #[tokio::test]
    async fn extra_connections_are_dropped_and_the_server_goes_on() {
        let dir = std::env::temp_dir().join(format!("ii-win-slots-{}", random_hex(6)));
        let identity = Identity::load_or_create(&dir).unwrap();
        let connector = tls_connector(&identity.fingerprint);
        let listener = TcpListener::bind("127.0.0.1:0").await.unwrap();
        let port = listener.local_addr().unwrap().port();
        let state =
            ServerState::new("PC".into(), port, identity, Arc::new(StubBackend::new())).unwrap();
        let server = tokio::spawn(async move {
            let _ = run_server_on(listener, state).await;
        });

        let mut idle = Vec::new();
        for _ in 0..MAX_CONNECTIONS {
            idle.push(TcpStream::connect(("127.0.0.1", port)).await.unwrap());
        }
        let mut extra = TcpStream::connect(("127.0.0.1", port)).await.unwrap();
        let read = tokio::time::timeout(Duration::from_secs(5), extra.read(&mut [0u8; 1])).await;
        assert!(matches!(read, Ok(Ok(0) | Err(_))));

        drop(idle);
        tokio::time::sleep(Duration::from_millis(200)).await;
        let tcp = TcpStream::connect(("127.0.0.1", port)).await.unwrap();
        let name = ServerName::try_from("localhost").unwrap();
        connector.connect(name, tcp).await.unwrap();

        server.abort();
        let _ = fs::remove_dir_all(&dir);
    }
}

#[cfg(test)]
mod incoming_tests {
    use super::*;
    use crate::backend::StubBackend;
    use crate::identity::random_hex;

    #[test]
    fn a_new_start_removes_cut_transfers() {
        let dir = std::env::temp_dir().join(format!("ii-win-parts-{}", random_hex(6)));
        let identity = Identity::load_or_create(&dir).unwrap();
        let incoming = dir.join("incoming");
        fs::create_dir_all(&incoming).unwrap();
        fs::write(incoming.join("old.part"), "half").unwrap();
        ServerState::new("PC".into(), 0, identity, Arc::new(StubBackend::new())).unwrap();
        assert_eq!(fs::read_dir(&incoming).unwrap().count(), 0);
        fs::remove_dir_all(dir).unwrap();
    }
}
