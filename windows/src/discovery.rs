use std::net::{IpAddr, SocketAddr};

use serde_json::json;
use tokio::net::UdpSocket;

/// Collect non-loopback IPv4 LAN addresses for QR codes and `hello.routes`.
pub fn local_ipv4_addrs() -> Vec<String> {
    if_addrs::get_if_addrs()
        .unwrap_or_default()
        .into_iter()
        .filter_map(|iface| {
            if iface.is_loopback() {
                return None;
            }
            match iface.ip() {
                IpAddr::V4(v4) if !v4.is_link_local() => Some(v4.to_string()),
                _ => None,
            }
        })
        .collect()
}

/// Runs the UDP discovery listener on `port`:
/// - Answers `iilink?` with host metadata.
/// - Broadcasts `iilink!` on startup so paired phones reconnect immediately.
pub async fn run_discovery(port: u16, fp: String, name: String) {
    let bind_addr = SocketAddr::from(([0, 0, 0, 0], port));
    let sock = match UdpSocket::bind(bind_addr).await {
        Ok(s) => s,
        Err(e) => {
            eprintln!("[discovery] failed to bind UDP :{port}: {e}");
            return;
        }
    };
    let _ = sock.set_broadcast(true);

    let payload = json!({
        "iilink": 1,
        "port": port,
        "fp": fp,
        "name": name,
    })
    .to_string();

    // Announce startup on LAN broadcast (matches ii_link's `iilink!` beacon).
    let announce = format!("iilink!{payload}");
    let _ = sock
        .send_to(announce.as_bytes(), SocketAddr::from(([255, 255, 255, 255], port)))
        .await;

    let mut buf = [0u8; 256];
    loop {
        let Ok((n, peer)) = sock.recv_from(&mut buf).await else {
            continue;
        };
        if buf[..n].starts_with(b"iilink?") {
            let _ = sock.send_to(payload.as_bytes(), peer).await;
        }
    }
}
