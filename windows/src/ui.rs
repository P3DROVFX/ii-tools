//! Local loopback HTTP dashboard (`http://127.0.0.1:<port>`) for pairing QR, paired devices,
//! connected phones, and live phone notifications / Live Updates.
//!
//! Uses zero external web framework crates: tiny raw HTTP/1.1 over `127.0.0.1` only.

use std::sync::Arc;

use qrcodegen::{QrCode, QrCodeEcc};
use serde_json::json;
use tokio::io::{AsyncReadExt, AsyncWriteExt};
use tokio::net::{TcpListener, TcpStream};

use crate::server::ServerState;

pub async fn run_dashboard(state: Arc<ServerState>, ui_port: u16) {
    let listener = match TcpListener::bind(("127.0.0.1", ui_port)).await {
        Ok(l) => l,
        Err(e) => {
            eprintln!("[ui] failed to bind 127.0.0.1:{ui_port}: {e}");
            return;
        }
    };
    println!("[ui] dashboard available at http://127.0.0.1:{ui_port}");

    loop {
        let Ok((stream, _)) = listener.accept().await else {
            continue;
        };
        let state = state.clone();
        tokio::spawn(async move {
            let _ = handle_http(stream, state).await;
        });
    }
}

async fn handle_http(mut stream: TcpStream, state: Arc<ServerState>) -> std::io::Result<()> {
    let mut buf = vec![0u8; 8192];
    let n = stream.read(&mut buf).await?;
    if n == 0 {
        return Ok(());
    }
    let req = String::from_utf8_lossy(&buf[..n]);
    let first_line = req.lines().next().unwrap_or("");
    let mut parts = first_line.split_whitespace();
    let method = parts.next().unwrap_or("GET");
    let path = parts.next().unwrap_or("/");

    match (method, path) {
        ("GET", "/") => {
            write_response(&mut stream, "200 OK", "text/html; charset=utf-8", DASHBOARD_HTML).await
        }
        ("GET", "/api/status") => {
            let peers = state.peers.lock().await.clone();
            let pairing = state.pairing.lock().await;
            let pair_info = pairing.as_ref().map(|w| {
                let uri = state.pair_uri_for(&w.secret);
                json!({
                    "uri": uri,
                    "svg": qr_svg(&uri),
                    "expiresMs": w.expires_ms,
                })
            });
            drop(pairing);
            let notifs = state.notifications.lock().await.clone();
            let live = state.live_updates.lock().await.clone();
            let body = json!({
                "name": state.name,
                "port": state.port,
                "fingerprint": state.identity.fingerprint,
                "locked": state.backend.is_locked(),
                "peers": peers,
                "pairing": pair_info,
                "notifications": notifs,
                "liveUpdates": live,
            })
            .to_string();
            write_response(&mut stream, "200 OK", "application/json", &body).await
        }
        ("POST", "/api/pair") => {
            let uri = state.open_pairing().await;
            let body = json!({
                "uri": uri,
                "svg": qr_svg(&uri),
            })
            .to_string();
            write_response(&mut stream, "200 OK", "application/json", &body).await
        }
        ("POST", p) if p.starts_with("/api/unpair/") => {
            let id = p.trim_start_matches("/api/unpair/");
            let mut peers = state.peers.lock().await;
            peers.retain(|peer| peer.id != id);
            let _ = state.identity.save_peers(&peers);
            write_response(&mut stream, "200 OK", "application/json", r#"{"ok":true}"#).await
        }
        ("POST", p) if p.starts_with("/api/notif/dismiss/") => {
            let key = url_decode(p.trim_start_matches("/api/notif/dismiss/"));
            state.dismiss_phone_notification(&key).await;
            write_response(&mut stream, "200 OK", "application/json", r#"{"ok":true}"#).await
        }
        _ => write_response(&mut stream, "404 Not Found", "text/plain", "Not found").await,
    }
}

async fn write_response(
    stream: &mut TcpStream,
    status: &str,
    content_type: &str,
    body: &str,
) -> std::io::Result<()> {
    let resp = format!(
        "HTTP/1.1 {status}\r\nContent-Type: {content_type}\r\nContent-Length: {}\r\nCache-Control: no-store\r\nConnection: close\r\n\r\n{body}",
        body.len()
    );
    stream.write_all(resp.as_bytes()).await
}

fn qr_svg(uri: &str) -> String {
    let Ok(qr) = QrCode::encode_text(uri, QrCodeEcc::Low) else {
        return String::new();
    };
    let border = 2;
    let dim = qr.size() + border * 2;
    let mut path = String::new();
    for y in 0..qr.size() {
        for x in 0..qr.size() {
            if qr.get_module(x, y) {
                path.push_str(&format!("M{},{}h1v1h-1z", x + border, y + border));
            }
        }
    }
    format!(
        r##"<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 {dim} {dim}" width="240" height="240"><rect width="100%" height="100%" fill="#ffffff" rx="12"/><path d="{path}" fill="#111111"/></svg>"##
    )
}

fn url_decode(s: &str) -> String {
    let mut out = Vec::with_capacity(s.len());
    let bytes = s.as_bytes();
    let mut i = 0;
    while i < bytes.len() {
        if bytes[i] == b'%' && i + 2 < bytes.len() {
            if let Ok(b) = u8::from_str_radix(&s[i + 1..i + 3], 16) {
                out.push(b);
                i += 3;
                continue;
            }
        }
        out.push(bytes[i]);
        i += 1;
    }
    String::from_utf8_lossy(&out).into_owned()
}

const DASHBOARD_HTML: &str = r#"<!doctype html>
<html lang="en">
<head>
<meta charset="utf-8" />
<meta name="viewport" content="width=device-width,initial-scale=1" />
<title>ii tools — Windows 11</title>
<style>
  :root { color-scheme: dark; --bg:#121318; --pane:#1d1f27; --hi:#282b36; --pri:#b8c4ff; --onpri:#1d2b61; --txt:#e4e6f0; --mut:#9ea3b8; --err:#ffb4ab; }
  * { box-sizing: border-box; font-family: "Segoe UI Variable", system-ui, sans-serif; }
  body { margin:0; background:var(--bg); color:var(--txt); padding:24px; max-width:920px; margin-inline:auto; }
  h1 { margin:0 0 4px; font-size:28px; letter-spacing:-0.02em; }
  .sub { color:var(--mut); font-size:14px; margin-bottom:20px; }
  .grid { display:grid; grid-template-columns:repeat(auto-fit,minmax(300px,1fr)); gap:16px; }
  .card { background:var(--pane); border-radius:24px; padding:20px; }
  .card h2 { margin:0 0 12px; font-size:15px; text-transform:uppercase; letter-spacing:0.06em; color:var(--mut); }
  button { background:var(--pri); color:var(--onpri); border:0; border-radius:999px; padding:10px 18px; font-weight:600; cursor:pointer; }
  button.ghost { background:var(--hi); color:var(--txt); }
  button.danger { background:#5c1d1d; color:var(--err); padding:6px 12px; font-size:12px; }
  .row { display:flex; align-items:center; justify-content:space-between; gap:12px; padding:10px 12px; background:var(--hi); border-radius:14px; margin-bottom:8px; }
  .qr { display:flex; flex-direction:column; align-items:center; gap:10px; margin-top:14px; }
  code { font-size:11px; color:var(--mut); word-break:break-all; }
  .empty { color:var(--mut); font-size:14px; }
</style>
</head>
<body>
  <h1 id="pcName">ii tools</h1>
  <div class="sub" id="pcSub">Loading…</div>
  <div class="grid">
    <div class="card">
      <h2>Pair a phone</h2>
      <button onclick="openPair()">Show pairing QR</button>
      <div id="qrBox" class="qr"></div>
    </div>
    <div class="card">
      <h2>Paired devices</h2>
      <div id="peers"></div>
    </div>
    <div class="card">
      <h2>Live Updates</h2>
      <div id="live"></div>
    </div>
    <div class="card">
      <h2>Phone Notifications</h2>
      <div id="notifs"></div>
    </div>
  </div>
<script>
async function refresh() {
  const r = await fetch('/api/status');
  const d = await r.json();
  document.getElementById('pcName').textContent = d.name + ' · Windows 11';
  document.getElementById('pcSub').textContent = `Port ${d.port} · SHA-256 ${d.fingerprint.slice(0,16)}…`;
  document.getElementById('qrBox').innerHTML = d.pairing
    ? d.pairing.svg + `<code>${d.pairing.uri}</code>`
    : '<span class="empty">Click "Show pairing QR" and scan with ii tools on Android.</span>';
  document.getElementById('peers').innerHTML = d.peers.length
    ? d.peers.map(p => `<div class="row"><div><b>${esc(p.name)}</b><br><small>${esc(p.model||p.id)}</small></div><button class="danger" onclick="unpair('${p.id}')">Forget</button></div>`).join('')
    : '<span class="empty">No phones paired yet.</span>';
  document.getElementById('live').innerHTML = d.liveUpdates.length
    ? d.liveUpdates.map(l => `<div class="row"><div><b>${esc(l.app||'Live')}</b> · ${esc(l.title||'')}<br><small>${esc(l.text||'')}</small></div></div>`).join('')
    : '<span class="empty">No active live updates.</span>';
  document.getElementById('notifs').innerHTML = d.notifications.length
    ? d.notifications.map(n => `<div class="row"><div><b>${esc(n.app)}</b> · ${esc(n.title)}<br><small>${esc(n.text)}</small></div><button class="ghost" onclick="dismissNotif('${encodeURIComponent(n.key)}')">Dismiss</button></div>`).join('')
    : '<span class="empty">No phone notifications.</span>';
}
function esc(s){return String(s||'').replace(/[&<>"]/g,c=>({'&':'&amp;','<':'&lt;','>':'&gt;','"':'&quot;'}[c]));}
async function openPair(){ await fetch('/api/pair',{method:'POST'}); refresh(); }
async function unpair(id){ await fetch('/api/unpair/'+id,{method:'POST'}); refresh(); }
async function dismissNotif(k){ await fetch('/api/notif/dismiss/'+k,{method:'POST'}); refresh(); }
refresh();
setInterval(refresh, 2500);
</script>
</body>
</html>
"#;
