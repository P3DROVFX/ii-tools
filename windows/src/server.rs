use std::fs::{self, File};
use std::io::Write;
use std::path::PathBuf;
use std::sync::Arc;
use std::time::Duration;

use futures_util::{SinkExt, StreamExt};
use qrcodegen::{QrCode, QrCodeEcc};
use serde_json::{json, Value};
use tokio::net::{TcpListener, TcpStream};
use tokio::sync::{broadcast, Mutex};
use tokio_rustls::TlsAcceptor;
use tokio_tungstenite::tungstenite::Message;

use crate::backend::PlatformBackend;
use crate::discovery::{local_ipv4_addrs, send_wol, wake_adapters};
use crate::identity::{constant_time_eq, now_ms, random_hex, sha256_hex, Identity, Peer};
use crate::lane::{handle_lane_connection, LaneRegistry, MAX_LANE_FILE_BYTES};
use crate::protocol::{
    audio_msg, clip_history_changed_msg, clip_history_msg, clip_text_msg, err_msg, hello_msg,
    ok_msg, pc_media_msg, state_msg, CmdErr, HostEvent, PhoneNotification,
};
use crate::screen::{handle_screen_ws, ScreenRegistry};

const MAX_WS_FILE_BYTES: u64 = 64 * 1024 * 1024;

#[derive(Default)]
struct PadTracker {
    width_mm: f32,
    height_mm: f32,
    prev_fingers: Vec<(u64, f32, f32)>,
    moved: bool,
    max_fingers: usize,
}

impl PadTracker {
    fn reset(&mut self, w: f32, h: f32) {
        self.width_mm = w.max(40.0);
        self.height_mm = h.max(40.0);
        self.prev_fingers.clear();
        self.moved = false;
        self.max_fingers = 0;
    }

    fn update(&mut self, fingers: Vec<(u64, f32, f32)>, backend: &dyn PlatformBackend) {
        if fingers.is_empty() {
            if !self.moved && self.max_fingers > 0 {
                let btn = if self.max_fingers >= 2 { "right" } else { "left" };
                backend.pad_button(btn, true);
                backend.pad_button(btn, false);
            }
            self.prev_fingers.clear();
            self.moved = false;
            self.max_fingers = 0;
            return;
        }
        self.max_fingers = self.max_fingers.max(fingers.len());
        if !self.prev_fingers.is_empty() && fingers.len() == self.prev_fingers.len() {
            let mut sum_dx = 0.0f32;
            let mut sum_dy = 0.0f32;
            let mut matched = 0usize;
            for &(id, x, y) in &fingers {
                if let Some(&(_, px, py)) = self.prev_fingers.iter().find(|&&(pid, _, _)| pid == id) {
                    sum_dx += x - px;
                    sum_dy += y - py;
                    matched += 1;
                }
            }
            if matched > 0 {
                let dx = (sum_dx / matched as f32) * self.width_mm * 14.0;
                let dy = (sum_dy / matched as f32) * self.height_mm * 14.0;
                if dx.abs() > 0.5 || dy.abs() > 0.5 {
                    self.moved = true;
                    if fingers.len() == 1 {
                        backend.pad_move(dx, dy);
                    } else if fingers.len() == 2 {
                        backend.pad_scroll(dx * 2.0, -dy * 2.0);
                    }
                }
            }
        }
        self.prev_fingers = fingers;
    }
}

pub struct PairingWindow {
    pub secret: String,
    pub expires_ms: u64,
}

pub struct ServerState {
    pub name: String,
    pub port: u16,
    pub identity: Identity,
    pub peers: Mutex<Vec<Peer>>,
    pub pairing: Mutex<Option<PairingWindow>>,
    pub backend: Arc<dyn PlatformBackend>,
    pub events: broadcast::Sender<HostEvent>,
    pub lanes: Arc<LaneRegistry>,
    pub screens: Arc<ScreenRegistry>,
    pub notifications: Mutex<Vec<PhoneNotification>>,
    pub live_updates: Mutex<Vec<Value>>,
}

struct IncomingFile {
    id: i64,
    name: String,
    purpose: String,
    target: String,
    expected_size: u64,
    received: u64,
    part_path: PathBuf,
    file: File,
}

impl ServerState {
    pub fn pair_uri_for(&self, secret: &str) -> String {
        let hosts = local_ipv4_addrs().join(",");
        let encoded_name = self.name.replace(' ', "%20");
        format!(
            "iilink://pair?v=1&h={hosts}&p={}&fp={}&s={secret}&n={encoded_name}",
            self.port, self.identity.fingerprint
        )
    }

    /// Opens a 5-minute pairing window and returns the `iilink://pair?v=1&...` URI.
    pub async fn open_pairing(&self) -> String {
        let secret = random_hex(16);
        let expires_ms = now_ms() + 5 * 60 * 1000;
        *self.pairing.lock().await = Some(PairingWindow {
            secret: secret.clone(),
            expires_ms,
        });
        self.pair_uri_for(&secret)
    }

    /// Dismisses a mirrored phone notification locally and tells all connected phones.
    pub async fn dismiss_phone_notification(&self, key: &str) {
        self.notifications.lock().await.retain(|n| n.key != key);
        self.backend.on_phone_notification_dismissed(key);
        let _ = self.events.send(HostEvent::DismissPhoneNotif(key.to_string()));
    }
}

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

    loop {
        let (stream, addr) = listener.accept().await?;
        let acceptor = acceptor.clone();
        let state = state.clone();
        tokio::spawn(async move {
            let mut peek = [0u8; 4];
            if stream.peek(&mut peek).await.ok() == Some(4) && &peek == b"IIL1" {
                handle_lane_connection(stream, acceptor, state.lanes.clone(), state.backend.clone())
                    .await;
                return;
            }
            if let Err(e) = handle_client(stream, acceptor, state).await {
                eprintln!("[server] {addr} closed: {e}");
            }
        });
    }
}

async fn handle_client(
    stream: TcpStream,
    acceptor: TlsAcceptor,
    state: Arc<ServerState>,
) -> Result<(), Box<dyn std::error::Error + Send + Sync>> {
    let tls_stream = acceptor.accept(stream).await?;
    let mut req_path = String::new();
    let mut ws = tokio_tungstenite::accept_hdr_async(
        tls_stream,
        |req: &tokio_tungstenite::tungstenite::handshake::server::Request,
         resp: tokio_tungstenite::tungstenite::handshake::server::Response| {
            req_path = req.uri().path().to_string();
            Ok(resp)
        },
    )
    .await?;

    if req_path == "/iilink/1/screen" {
        handle_screen_ws(ws, state.screens.clone(), state.backend.clone()).await;
        return Ok(());
    }

    // First frame must be `pair` or `auth`.
    let first = match ws.next().await {
        Some(Ok(Message::Text(txt))) => serde_json::from_str::<Value>(&txt)?,
        _ => return Ok(()),
    };

    let t = first.get("t").and_then(Value::as_str).unwrap_or("");
    let authed_peer_id = match t {
        "pair" => {
            let secret = first.get("secret").and_then(Value::as_str).unwrap_or("");
            let dev_name = first.get("name").and_then(Value::as_str).unwrap_or("Phone");
            let model = first.get("model").and_then(Value::as_str).unwrap_or("");
            let mut guard = state.pairing.lock().await;
            let valid = guard
                .as_ref()
                .map(|w| now_ms() <= w.expires_ms && constant_time_eq(&w.secret, secret))
                .unwrap_or(false);
            if !valid {
                let code = if guard.is_none() { "not_pairing" } else { "bad_secret" };
                let _ = ws
                    .send(Message::Text(
                        json!({"t":"authErr","code":code}).to_string().into(),
                    ))
                    .await;
                return Ok(());
            }
            *guard = None;
            drop(guard);

            let id = random_hex(6);
            let token = random_hex(32);
            let peer = Peer {
                id: id.clone(),
                name: dev_name.to_string(),
                model: model.to_string(),
                token_hash: sha256_hex(&token),
                paired_at: now_ms(),
                last_seen: now_ms(),
            };
            {
                let mut peers = state.peers.lock().await;
                peers.push(peer);
                let _ = state.identity.save_peers(&peers);
            }
            let reply = json!({
                "t": "paired",
                "id": id,
                "token": token,
                "name": state.name,
            });
            ws.send(Message::Text(reply.to_string().into())).await?;
            println!("[server] paired new device: {dev_name} ({id})");
            id
        }
        "auth" => {
            let id = first.get("id").and_then(Value::as_str).unwrap_or("");
            let token = first.get("token").and_then(Value::as_str).unwrap_or("");
            let hash = sha256_hex(token);
            let mut peers = state.peers.lock().await;
            let found = peers.iter_mut().find(|p| p.id == id);
            match found {
                Some(p) if constant_time_eq(&p.token_hash, &hash) => {
                    p.last_seen = now_ms();
                    let _ = state.identity.save_peers(&peers);
                    let reply = json!({ "t": "authOk", "name": state.name });
                    ws.send(Message::Text(reply.to_string().into())).await?;
                    id.to_string()
                }
                Some(_) => {
                    let _ = ws
                        .send(Message::Text(
                            json!({"t":"authErr","code":"bad_token"}).to_string().into(),
                        ))
                        .await;
                    return Ok(());
                }
                None => {
                    let _ = ws
                        .send(Message::Text(
                            json!({"t":"authErr","code":"unknown_device"})
                                .to_string()
                                .into(),
                        ))
                        .await;
                    return Ok(());
                }
            }
        }
        _ => {
            let _ = ws
                .send(Message::Text(
                    json!({"t":"authErr","code":"expected_auth"}).to_string().into(),
                ))
                .await;
            return Ok(());
        }
    };

    // Push initial hello + state + audio + pcMedia snapshots.
    let hello = hello_msg(
        &state.name,
        state.backend.capabilities(),
        &state.backend.actions(),
        state.backend.share_targets(),
        &local_ipv4_addrs(),
        &wake_adapters(),
    );
    ws.send(Message::Text(hello.to_string().into())).await?;
    ws.send(Message::Text(
        state_msg(state.backend.is_locked()).to_string().into(),
    ))
    .await?;
    if let Some(audio) = state.backend.audio_state() {
        ws.send(Message::Text(audio_msg(&audio).to_string().into())).await?;
    }
    ws.send(Message::Text(
        pc_media_msg(state.backend.media_state().as_ref())
            .to_string()
            .into(),
    ))
    .await?;

    let mut rx = state.events.subscribe();
    let mut ping_interval = tokio::time::interval(Duration::from_secs(60));
    ping_interval.tick().await;

    let mut quiet = false;
    let mut clip_history_sub = false;
    let mut incoming: Option<IncomingFile> = None;
    let mut pad = PadTracker::default();
    let (lane_done_tx, mut lane_done_rx) = tokio::sync::mpsc::channel::<(i64, Result<(), CmdErr>)>(8);

    loop {
        tokio::select! {
            Some((id, res)) = lane_done_rx.recv() => {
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
            ev = rx.recv() => {
                let Ok(ev) = ev else { continue };
                match ev {
                    HostEvent::LockChanged(locked) => {
                        if !quiet {
                            let _ = ws.send(Message::Text(state_msg(locked).to_string().into())).await;
                        }
                    }
                    HostEvent::AudioChanged(audio) => {
                        if !quiet {
                            let _ = ws.send(Message::Text(audio_msg(&audio).to_string().into())).await;
                        }
                    }
                    HostEvent::MediaChanged(media) => {
                        // PC media updates reach the lockscreen even while quiet.
                        let _ = ws.send(Message::Text(pc_media_msg(media.as_ref()).to_string().into())).await;
                    }
                    HostEvent::ClipboardText(text) => {
                        if !quiet {
                            let _ = ws.send(Message::Text(clip_text_msg(&text).to_string().into())).await;
                        }
                    }
                    HostEvent::ClipboardHistoryChanged => {
                        if clip_history_sub && !state.backend.is_locked() {
                            let _ = ws.send(Message::Text(clip_history_changed_msg().to_string().into())).await;
                        }
                    }
                    HostEvent::DismissPhoneNotif(key) => {
                        let _ = ws
                            .send(Message::Text(
                                json!({"t":"notifAct","key":key,"a":"dismiss"}).to_string().into(),
                            ))
                            .await;
                    }
                }
            }
            frame = ws.next() => {
                let Some(frame) = frame else { break };
                match frame? {
                    Message::Binary(bytes) => {
                        if let Some(mut f) = incoming.take() {
                            let next_len = f.received + bytes.len() as u64;
                            if next_len > f.expected_size || f.file.write_all(&bytes).is_err() {
                                let _ = fs::remove_file(&f.part_path);
                                let _ = ws.send(Message::Text(err_msg(f.id, CmdErr::Write).to_string().into())).await;
                            } else {
                                f.received = next_len;
                                if f.received == f.expected_size {
                                    drop(f.file);
                                    let res = state.backend.on_file_received(&f.purpose, &f.target, &f.name, &f.part_path);
                                    let reply = match res {
                                        Ok(()) => ok_msg(f.id),
                                        Err(e) => {
                                            let _ = fs::remove_file(&f.part_path);
                                            err_msg(f.id, e)
                                        }
                                    };
                                    let _ = ws.send(Message::Text(reply.to_string().into())).await;
                                } else {
                                    incoming = Some(f);
                                }
                            }
                        }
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
                                if was_quiet && !quiet {
                                    let _ = ws.send(Message::Text(state_msg(state.backend.is_locked()).to_string().into())).await;
                                    if let Some(audio) = state.backend.audio_state() {
                                        let _ = ws.send(Message::Text(audio_msg(&audio).to_string().into())).await;
                                    }
                                }
                            }
                            "unpair" => {
                                let mut peers = state.peers.lock().await;
                                peers.retain(|p| p.id != authed_peer_id);
                                let _ = state.identity.save_peers(&peers);
                                break;
                            }
                            "file" => {
                                if let Some(prev) = incoming.take() {
                                    let _ = fs::remove_file(&prev.part_path);
                                }
                                let id = v.get("id").and_then(Value::as_i64).unwrap_or(0);
                                let size = v.get("size").and_then(Value::as_u64).unwrap_or(0);
                                let name = v.get("name").and_then(Value::as_str).unwrap_or("file");
                                let purpose = v.get("purpose").and_then(Value::as_str).unwrap_or("share");
                                let target = v.get("target").and_then(Value::as_str).unwrap_or("downloads");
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
                                let part_path = inc_dir.join(format!("{authed_peer_id}-{id}.part"));
                                if want_lane {
                                    let (token, rx) = state
                                        .lanes
                                        .arm_upload(
                                            name.to_string(),
                                            purpose.to_string(),
                                            target.to_string(),
                                            size,
                                            part_path,
                                        )
                                        .await;
                                    let tx_done = lane_done_tx.clone();
                                    tokio::spawn(async move {
                                        if let Ok(res) = rx.await {
                                            let _ = tx_done.send((id, res)).await;
                                        }
                                    });
                                    let _ = ws
                                        .send(Message::Text(
                                            json!({"t":"lane","id":id,"token":token}).to_string().into(),
                                        ))
                                        .await;
                                    continue;
                                }
                                match File::create(&part_path) {
                                    Ok(file) => {
                                        incoming = Some(IncomingFile {
                                            id,
                                            name: name.to_string(),
                                            purpose: purpose.to_string(),
                                            target: target.to_string(),
                                            expected_size: size,
                                            received: 0,
                                            part_path,
                                            file,
                                        });
                                    }
                                    Err(_) => {
                                        let _ = ws.send(Message::Text(err_msg(id, CmdErr::Write).to_string().into())).await;
                                    }
                                }
                            }
                            "sub" => {
                                if v.get("what").and_then(Value::as_str) == Some("clipHistory") {
                                    clip_history_sub = v.get("on").and_then(Value::as_bool).unwrap_or(false);
                                }
                            }
                            "unsub" => {
                                if v.get("what").and_then(Value::as_str) == Some("clipHistory") {
                                    clip_history_sub = false;
                                }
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
                                let reply = match res {
                                    Ok(()) => ok_msg(id),
                                    Err(e) => err_msg(id, e),
                                };
                                ws.send(Message::Text(reply.to_string().into())).await?;

                                if action == "lock" {
                                    let _ = state.events.send(HostEvent::LockChanged(state.backend.is_locked()));
                                } else if matches!(action, "volume" | "mute" | "default") {
                                    if let Some(audio) = state.backend.audio_state() {
                                        let _ = state.events.send(HostEvent::AudioChanged(audio));
                                    }
                                } else if action == "pcMedia" {
                                    let _ = state.events.send(HostEvent::MediaChanged(state.backend.media_state()));
                                } else if matches!(action, "clip" | "clipCopyPc") {
                                    let _ = state.events.send(HostEvent::ClipboardHistoryChanged);
                                }
                            }
                            "notif" => {
                                if let Some(n) = v.get("n").and_then(|o| serde_json::from_value::<PhoneNotification>(o.clone()).ok()) {
                                    {
                                        let mut list = state.notifications.lock().await;
                                        list.retain(|x| x.key != n.key);
                                        list.insert(0, n.clone());
                                        list.truncate(60);
                                    }
                                    state.backend.on_phone_notification(n);
                                }
                            }
                            "notifs" => {
                                if let Some(arr) = v.get("list").and_then(Value::as_array) {
                                    let parsed: Vec<PhoneNotification> = arr
                                        .iter()
                                        .filter_map(|item| serde_json::from_value(item.clone()).ok())
                                        .collect();
                                    *state.notifications.lock().await = parsed.clone();
                                    for n in parsed {
                                        state.backend.on_phone_notification(n);
                                    }
                                }
                            }
                            "notifGone" => {
                                if let Some(key) = v.get("key").and_then(Value::as_str) {
                                    state.notifications.lock().await.retain(|x| x.key != key);
                                    state.backend.on_phone_notification_dismissed(key);
                                }
                            }
                            "live" => {
                                if let Some(p) = v.get("p") {
                                    let id = p.get("id").and_then(Value::as_str).unwrap_or("");
                                    {
                                        let mut list = state.live_updates.lock().await;
                                        list.retain(|x| x.get("id").and_then(Value::as_str) != Some(id));
                                        list.insert(0, p.clone());
                                    }
                                    state.backend.on_live_update(p);
                                }
                            }
                            "liveGone" => {
                                if let Some(id) = v.get("id").and_then(Value::as_str) {
                                    state.live_updates.lock().await.retain(|x| x.get("id").and_then(Value::as_str) != Some(id));
                                    state.backend.on_live_gone(id);
                                }
                            }
                            "pad" => {
                                if let Some(a) = v.get("a").and_then(Value::as_str) {
                                    match a {
                                        "start" => {
                                            let w = v.get("w").and_then(Value::as_f64).unwrap_or(100.0) as f32;
                                            let h = v.get("h").and_then(Value::as_f64).unwrap_or(60.0) as f32;
                                            pad.reset(w, h);
                                        }
                                        "stop" => pad.reset(100.0, 60.0),
                                        _ => {}
                                    }
                                } else if let Some(btn) = v.get("btn").and_then(Value::as_str) {
                                    let down = v.get("down").and_then(Value::as_bool).unwrap_or(false);
                                    state.backend.pad_button(btn, down);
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
                                    pad.update(fingers, state.backend.as_ref());
                                }
                            }
                            "kbd" => {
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
                            "screen" => {
                                match v.get("a").and_then(Value::as_str).unwrap_or("") {
                                    "monitors" => {
                                        let list: Vec<Value> = state
                                            .backend
                                            .monitors()
                                            .into_iter()
                                            .map(|m| json!({"name":m.name,"w":m.w,"h":m.h,"focused":m.focused}))
                                            .collect();
                                        let _ = ws
                                            .send(Message::Text(
                                                json!({"t":"screen","monitors":list}).to_string().into(),
                                            ))
                                            .await;
                                    }
                                    "start" => {
                                        if state.backend.is_locked() {
                                            let _ = ws.send(Message::Text(json!({"t":"screen","err":"locked"}).to_string().into())).await;
                                            continue;
                                        }
                                        let mode = v.get("mode").and_then(Value::as_str).unwrap_or("mirror");
                                        if mode != "mirror" {
                                            let _ = ws.send(Message::Text(json!({"t":"screen","err":"disabled"}).to_string().into())).await;
                                            continue;
                                        }
                                        let mon = state.backend.monitors().into_iter().next();
                                        let w = mon.as_ref().map(|m| m.w).unwrap_or(1920);
                                        let h = mon.as_ref().map(|m| m.h).unwrap_or(1080);
                                        let fps = v.get("fps").and_then(Value::as_u64).unwrap_or(60) as u32;
                                        let bitrate = v.get("bitrate").and_then(Value::as_u64).unwrap_or(12_000_000) as u32;
                                        let (sid, token) = state.screens.arm_mirror(w, h, fps, bitrate).await;
                                        let _ = ws
                                            .send(Message::Text(
                                                json!({
                                                    "t": "screen",
                                                    "state": "ready",
                                                    "transport": "ws",
                                                    "token": token,
                                                    "sid": sid,
                                                    "w": w,
                                                    "h": h,
                                                })
                                                .to_string()
                                                .into(),
                                            ))
                                            .await;
                                    }
                                    "stop" => {
                                        state.screens.stop().await;
                                    }
                                    _ => {}
                                }
                            }
                            "wakeFor" => {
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
                    Message::Close(_) => break,
                    _ => {}
                }
            }
        }
    }

    if let Some(prev) = incoming {
        let _ = fs::remove_file(&prev.part_path);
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
            let id = obj.get("id").and_then(Value::as_i64).ok_or(CmdErr::BadArg)? as i32;
            let vol = obj.get("vol").and_then(Value::as_f64).ok_or(CmdErr::BadArg)? as f32;
            backend.set_volume(id, vol.clamp(0.0, 1.0))
        }
        "mute" => {
            let obj = arg.and_then(Value::as_object).ok_or(CmdErr::BadArg)?;
            let id = obj.get("id").and_then(Value::as_i64).ok_or(CmdErr::BadArg)? as i32;
            let mute = obj.get("mute").and_then(Value::as_bool).ok_or(CmdErr::BadArg)?;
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
            let text = backend.clipboard_history_item(cid).ok_or(CmdErr::NotFound)?;
            backend.set_clipboard_text(&text)
        }
        "share" => {
            let obj = arg.and_then(Value::as_object).ok_or(CmdErr::BadArg)?;
            let to = obj.get("to").and_then(Value::as_str).ok_or(CmdErr::BadArg)?;
            let text = obj.get("text").and_then(Value::as_str).ok_or(CmdErr::BadArg)?;
            match to {
                "browser" => backend.open_url(text),
                _ => Err(CmdErr::Unsupported),
            }
        }
        _ => Err(CmdErr::UnknownAction),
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
    async fn full_iilink_windows_lifecycle_and_fast_lane() {
        let dir = std::env::temp_dir().join(format!("ii-win-e2e-{}", random_hex(6)));
        let identity = Identity::load_or_create(&dir).unwrap();
        let fp = identity.fingerprint.clone();
        let listener = TcpListener::bind("127.0.0.1:0").await.unwrap();
        let port = listener.local_addr().unwrap().port();
        let (events_tx, _) = broadcast::channel(64);
        let state = Arc::new(ServerState {
            name: "Win11-Test".into(),
            port,
            identity,
            peers: Mutex::new(Vec::new()),
            pairing: Mutex::new(None),
            backend: Arc::new(StubBackend::new()),
            events: events_tx,
            lanes: Arc::new(LaneRegistry::new()),
            screens: Arc::new(ScreenRegistry::new()),
            notifications: Mutex::new(Vec::new()),
            live_updates: Mutex::new(Vec::new()),
        });

        let pair_uri = state.open_pairing().await;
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
        assert!(caps.contains(&"clipHistory"));

        // Consume initial state / audio / pcMedia snapshots.
        assert_eq!(next_json(&mut ws).await["t"], "state");
        assert_eq!(next_json(&mut ws).await["t"], "audio");
        assert_eq!(next_json(&mut ws).await["t"], "pcMedia");

        // 3. Test Screen Mirror vs Extend gating.
        ws.send(Message::Text(
            json!({"t":"screen","a":"start","mode":"extend"}).to_string().into(),
        ))
        .await
        .unwrap();
        let ext_res = next_json(&mut ws).await;
        assert_eq!(ext_res["err"], "disabled");

        ws.send(Message::Text(
            json!({"t":"screen","a":"start","mode":"mirror","fps":60,"bitrate":8000000})
                .to_string()
                .into(),
        ))
        .await
        .unwrap();
        let mir_res = next_json(&mut ws).await;
        assert_eq!(mir_res["state"], "ready");
        assert!(!mir_res["token"].as_str().unwrap().is_empty());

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

        // 5. Test bidirectional notification dismiss.
        ws.send(Message::Text(
            json!({"t":"notif","n":{"key":"k1","pkg":"com.test","app":"Test","title":"Hi","text":"Body","time":1}})
                .to_string()
                .into(),
        ))
        .await
        .unwrap();
        tokio::time::sleep(Duration::from_millis(50)).await;
        state.dismiss_phone_notification("k1").await;
        let notif_act = next_json(&mut ws).await;
        assert_eq!(notif_act["t"], "notifAct");
        assert_eq!(notif_act["a"], "dismiss");
        assert_eq!(notif_act["key"], "k1");

        // 6. Test Lock + locked command rejection.
        ws.send(Message::Text(json!({"t":"cmd","id":9,"a":"lock"}).to_string().into()))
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
            json!({"t":"auth","id":dev_id,"token":token}).to_string().into(),
        ))
        .await
        .unwrap();
        assert_eq!(next_json(&mut ws2).await["t"], "authOk");

        srv_task.abort();
        let _ = fs::remove_dir_all(&dir);
    }
}
