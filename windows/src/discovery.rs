use std::net::{IpAddr, Ipv4Addr, SocketAddr};

use serde_json::json;
use tokio::net::UdpSocket;

use crate::protocol::WakeAdapter;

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

#[cfg(not(windows))]
pub fn wake_adapters() -> Vec<WakeAdapter> {
    Vec::new()
}

/// Use the broadcast address of each adapter, without launching getmac.
#[cfg(windows)]
pub fn wake_adapters() -> Vec<WakeAdapter> {
    use windows::Win32::NetworkManagement::IpHelper::{
        GetIfEntry, IF_TYPE_ETHERNET_CSMACD, IF_TYPE_IEEE80211, MIB_IFROW,
    };

    let mut adapters = Vec::new();
    for iface in if_addrs::get_if_addrs().unwrap_or_default() {
        let Some(index) = iface.index else { continue };
        let if_addrs::IfAddr::V4(v4) = iface.addr else {
            continue;
        };
        if v4.ip.is_loopback() || v4.ip.is_link_local() || v4.ip.is_unspecified() {
            continue;
        }
        let mut row = MIB_IFROW {
            dwIndex: index,
            ..Default::default()
        };
        if unsafe { GetIfEntry(&mut row) } != 0
            || row.dwPhysAddrLen != 6
            || !matches!(row.dwType, IF_TYPE_ETHERNET_CSMACD | IF_TYPE_IEEE80211)
            || row.bPhysAddr[..6] == [0; 6]
        {
            continue;
        }
        let broadcast = v4
            .broadcast
            .unwrap_or_else(|| Ipv4Addr::from(u32::from(v4.ip) | !u32::from(v4.netmask)));
        let mac = row.bPhysAddr[..6]
            .iter()
            .map(|b| format!("{b:02x}"))
            .collect::<Vec<_>>()
            .join(":");
        adapters.push(WakeAdapter {
            iface: iface.name,
            mac,
            broadcast: broadcast.to_string(),
            wifi: row.dwType == IF_TYPE_IEEE80211,
        });
    }
    adapters.sort_by_key(|a| a.wifi);
    adapters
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
        .send_to(
            announce.as_bytes(),
            SocketAddr::from(([255, 255, 255, 255], port)),
        )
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

/// Sends a standard 102-byte Wake-on-LAN magic packet to a MAC address over UDP ports 9 & 7.
pub async fn send_wol(mac: &str, broadcast: Option<&str>) -> bool {
    let Some(mac_bytes) = parse_mac(mac) else {
        return false;
    };
    let mut pkt = [0u8; 102];
    pkt[..6].fill(0xFF);
    for i in 0..16 {
        pkt[6 + i * 6..12 + i * 6].copy_from_slice(&mac_bytes);
    }
    let Ok(sock) = UdpSocket::bind(SocketAddr::from(([0, 0, 0, 0], 0))).await else {
        return false;
    };
    let _ = sock.set_broadcast(true);
    let mut sent = false;
    let mut addrs = vec!["255.255.255.255".to_string()];
    if let Some(b) = broadcast.filter(|s| !s.is_empty() && *s != "255.255.255.255") {
        addrs.insert(0, b.to_string());
    }
    for addr in addrs {
        if let Ok(ip) = addr.parse::<Ipv4Addr>() {
            for port in [9u16, 7u16] {
                if sock
                    .send_to(&pkt, SocketAddr::from((ip, port)))
                    .await
                    .is_ok()
                {
                    sent = true;
                }
            }
        }
    }
    sent
}

fn parse_mac(mac: &str) -> Option<[u8; 6]> {
    let parts: Vec<&str> = mac.split([':', '-']).collect();
    if parts.len() != 6 {
        return None;
    }
    let mut out = [0u8; 6];
    for (i, p) in parts.iter().enumerate() {
        out[i] = u8::from_str_radix(p, 16).ok()?;
    }
    Some(out)
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn mac_parser_accepts_colon_and_dash() {
        assert_eq!(
            parse_mac("aa:bb:cc:dd:ee:ff"),
            Some([0xaa, 0xbb, 0xcc, 0xdd, 0xee, 0xff])
        );
        assert_eq!(
            parse_mac("01-23-45-67-89-AB"),
            Some([0x01, 0x23, 0x45, 0x67, 0x89, 0xab])
        );
        assert_eq!(parse_mac("invalid"), None);
    }
}
