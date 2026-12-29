use std::sync::Arc;

use futures_util::{SinkExt, StreamExt};
use qrcodegen::{QrCode, QrCodeEcc};
use serde_json::{json, Value};
use tokio::net::{TcpListener, TcpStream};
use tokio::sync::Mutex;
use tokio_rustls::TlsAcceptor;
use tokio_tungstenite::tungstenite::Message;

use crate::backend::PlatformBackend;
use crate::discovery::local_ipv4_addrs;
use crate::identity::{constant_time_eq, now_ms, random_hex, sha256_hex, Identity, Peer};
use crate::protocol::{audio_msg, err_msg, hello_msg, ok_msg, pc_media_msg, state_msg, CmdErr};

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
}

impl ServerState {
    /// Opens a 5-minute pairing window and returns the `iilink://pair?v=1&...` URI.
    pub async fn open_pairing(&self) -> String {
        let secret = random_hex(16);
        let expires_ms = now_ms() + 5 * 60 * 1000;
        *self.pairing.lock().await = Some(PairingWindow {
            secret: secret.clone(),
            expires_ms,
        });
        let hosts = local_ipv4_addrs().join(",");
        let encoded_name = self.name.replace(' ', "%20");
        format!(
            "iilink://pair?v=1&h={hosts}&p={}&fp={}&s={secret}&n={encoded_name}",
            self.port, self.identity.fingerprint
        )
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
    let acceptor = TlsAcceptor::from(state.identity.tls_config.clone());
    println!(
        "[server] listening on TLS :{} (fp={}…)",
        state.port,
        &state.identity.fingerprint[..12]
    );

    loop {
        let (stream, addr) = listener.accept().await?;
        let acceptor = acceptor.clone();
        let state = state.clone();
        tokio::spawn(async move {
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
    let mut ws = tokio_tungstenite::accept_async(tls_stream).await?;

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
                    .send(Message::Text(json!({"t":"authErr","code":code}).to_string().into()))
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
                        .send(Message::Text(json!({"t":"authErr","code":"bad_token"}).to_string().into()))
                        .await;
                    return Ok(());
                }
                None => {
                    let _ = ws
                        .send(Message::Text(json!({"t":"authErr","code":"unknown_device"}).to_string().into()))
                        .await;
                    return Ok(());
                }
            }
        }
        _ => {
            let _ = ws
                .send(Message::Text(json!({"t":"authErr","code":"expected_auth"}).to_string().into()))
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
    );
    ws.send(Message::Text(hello.to_string().into())).await?;
    ws.send(Message::Text(state_msg(state.backend.is_locked()).to_string().into()))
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

    while let Some(frame) = ws.next().await {
        let msg = match frame? {
            Message::Text(txt) => serde_json::from_str::<Value>(&txt).ok(),
            Message::Ping(p) => {
                let _ = ws.send(Message::Pong(p)).await;
                None
            }
            Message::Close(_) => break,
            _ => None,
        };
        let Some(v) = msg else { continue };
        match v.get("t").and_then(Value::as_str).unwrap_or("") {
            "ping" => {
                let id = v.get("id").and_then(Value::as_i64).unwrap_or(0);
                let _ = ws
                    .send(Message::Text(json!({"t":"pong","id":id}).to_string().into()))
                    .await;
            }
            "unpair" => {
                let mut peers = state.peers.lock().await;
                peers.retain(|p| p.id != authed_peer_id);
                let _ = state.identity.save_peers(&peers);
                break;
            }
            "cmd" => {
                let id = v.get("id").and_then(Value::as_i64).unwrap_or(0);
                let action = v.get("a").and_then(Value::as_str).unwrap_or("");
                let arg = v.get("arg");
                let res = handle_cmd(state.backend.as_ref(), action, arg);
                let reply = match res {
                    Ok(()) => ok_msg(id),
                    Err(e) => err_msg(id, e),
                };
                ws.send(Message::Text(reply.to_string().into())).await?;

                // Re-push affected state after state-changing commands.
                if action == "lock" {
                    ws.send(Message::Text(state_msg(state.backend.is_locked()).to_string().into()))
                        .await?;
                } else if matches!(action, "volume" | "mute" | "default") {
                    if let Some(audio) = state.backend.audio_state() {
                        ws.send(Message::Text(audio_msg(&audio).to_string().into())).await?;
                    }
                } else if action == "pcMedia" {
                    ws.send(Message::Text(
                        pc_media_msg(state.backend.media_state().as_ref())
                            .to_string()
                            .into(),
                    ))
                    .await?;
                }
            }
            "notif" => {
                if let Some(n) = v.get("n").and_then(|o| serde_json::from_value(o.clone()).ok()) {
                    state.backend.on_phone_notification(n);
                }
            }
            "notifGone" => {
                if let Some(key) = v.get("key").and_then(Value::as_str) {
                    state.backend.on_phone_notification_dismissed(key);
                }
            }
            _ => {}
        }
    }

    Ok(())
}

fn handle_cmd(backend: &dyn PlatformBackend, action: &str, arg: Option<&Value>) -> Result<(), CmdErr> {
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
