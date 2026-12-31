use std::collections::{BTreeSet, HashMap};
use std::fs;
use std::net::{IpAddr, Ipv4Addr, SocketAddr};
use std::path::{Path, PathBuf};
use std::sync::{Arc, Mutex};
use std::time::{Duration, Instant, SystemTime};

use serde_json::json;
use tokio::net::UdpSocket;
use tokio::sync::{watch, Notify};

use crate::protocol::WakeAdapter;
use crate::server::ServerState;

/// How the host finds out that a phone is gone, and tells it that the PC is back.
pub struct Beacon {
    /// Asks each connection to prove that the phone is still there.
    pub check: watch::Sender<()>,
    /// A connection had no answer to that.
    pub lost: Notify,
    /// An address of this PC came or went.
    pub moved: Arc<Notify>,
    pub addresses: Addresses,
}

impl Beacon {
    pub fn load(dir: &Path) -> Self {
        Self {
            check: watch::channel(()).0,
            lost: Notify::new(),
            moved: Arc::default(),
            addresses: Addresses::load(dir),
        }
    }
}

/// A phone in deep sleep can take a moment to answer.
pub const ANSWER_WAIT: Duration = Duration::from_secs(4);

/// Where each phone last connected from. Losing the file only costs the direct message
/// at the next start: the broadcasts still go out.
pub struct Addresses {
    path: PathBuf,
    known: Mutex<HashMap<String, IpAddr>>,
}

impl Addresses {
    fn load(dir: &Path) -> Self {
        let path = dir.join("addresses.json");
        let known = fs::read(&path)
            .ok()
            .and_then(|data| serde_json::from_slice(&data).ok())
            .unwrap_or_default();
        Self {
            path,
            known: Mutex::new(known),
        }
    }

    fn get(&self, id: &str) -> Option<IpAddr> {
        self.known.lock().unwrap().get(id).copied()
    }

    pub fn set(&self, id: &str, addr: Option<IpAddr>) {
        let mut known = self.known.lock().unwrap();
        let old = match addr {
            Some(addr) => known.insert(id.into(), addr),
            None => known.remove(id),
        };
        if old != addr {
            if let Ok(data) = serde_json::to_vec(&*known) {
                let _ = fs::write(&self.path, data);
            }
        }
    }
}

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
        let broadcast = broadcast_of(&v4);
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

/// Runs the UDP discovery listener on the link's port:
/// - Answers `iilink?` with host metadata.
/// - Sends `iilink!` so that paired phones reconnect at once when the PC is back.
pub async fn run_discovery(state: Arc<ServerState>) {
    let bind_addr = SocketAddr::from(([0, 0, 0, 0], state.port));
    let sock = match UdpSocket::bind(bind_addr).await {
        Ok(s) => s,
        Err(e) => {
            eprintln!("[discovery] failed to bind UDP :{}: {e}", state.port);
            return;
        }
    };
    let _ = sock.set_broadcast(true);
    #[cfg(windows)]
    let _watch = addresses::watch(state.beacon.moved.clone());
    tokio::join!(answer(&sock, &state), announce(&sock, &state));
}

fn metadata(state: &ServerState) -> String {
    json!({
        "iilink": 1,
        "port": state.port,
        "fp": state.identity.fingerprint,
        "name": state.name,
    })
    .to_string()
}

async fn answer(sock: &UdpSocket, state: &ServerState) {
    let mut buf = [0u8; 256];
    loop {
        let Ok((n, peer)) = sock.recv_from(&mut buf).await else {
            continue;
        };
        if buf[..n].starts_with(b"iilink?") {
            let _ = sock.send_to(metadata(state).as_bytes(), peer).await;
        }
    }
}

/// Seconds after a start, a resume or a network change. The network may still be
/// settling, so there are a few tries, as in the Linux helper (PROTOCOL.md, "Discovery").
const BURST: [u64; 5] = [0, 3, 10, 30, 90];
/// How often to look for a resume or another network once the burst is over. Windows also
/// tells when an address comes or goes: two networks can give this PC the very same one.
const TICK: Duration = Duration::from_secs(15);
/// A wait that took this much longer by the wall clock means that the PC slept.
const SLEPT: Duration = Duration::from_secs(10);

/// Tells the paired phones that aren't connected that the PC is up. In the background a
/// phone otherwise waits for its next try, which can take minutes.
pub async fn announce(sock: &UdpSocket, state: &ServerState) {
    let mut started = Instant::now();
    let mut next = 0;
    let mut network = lan_addrs();
    loop {
        let wait = match BURST.get(next) {
            Some(&at) => (started + Duration::from_secs(at))
                .saturating_duration_since(Instant::now())
                .min(TICK),
            None => TICK,
        };
        let wall = SystemTime::now();
        let (lost, moved) = tokio::select! {
            _ = tokio::time::sleep(wait) => (false, false),
            _ = state.beacon.lost.notified() => (true, false),
            _ = state.beacon.moved.notified() => (false, true),
        };
        let resumed = wall.elapsed().unwrap_or_default() > wait + SLEPT;
        let current = lan_addrs();
        let left = moved || network.iter().any(|addr| !current.contains(addr));
        let changed = moved || network != current;
        network = current;
        if resumed || left {
            // The sockets may be dead without the host having noticed.
            state.beacon.check.send_replace(());
        }
        let now = Instant::now();
        if resumed || changed {
            started = now;
            next = 0;
        }
        let due = BURST
            .get(next)
            .is_some_and(|&at| started + Duration::from_secs(at) <= now);
        if due {
            next += 1;
        }
        if due || lost {
            tell_phones(sock, state, &network).await;
        }
    }
}

async fn tell_phones(sock: &UdpSocket, state: &ServerState, network: &[(Ipv4Addr, Ipv4Addr)]) {
    let away: Vec<Option<IpAddr>> = {
        let peers = state.peers.lock().unwrap();
        peers
            .iter()
            .filter(|p| !state.devices.connected(&p.id))
            .map(|p| state.beacon.addresses.get(&p.id))
            .collect()
    };
    if away.is_empty() {
        return;
    }
    // Windows sends 255.255.255.255 through one adapter only, so each network gets its own.
    let targets: BTreeSet<IpAddr> = away
        .into_iter()
        .flatten()
        .chain(network.iter().map(|&(_, broadcast)| IpAddr::V4(broadcast)))
        .chain([IpAddr::V4(Ipv4Addr::BROADCAST)])
        .collect();
    let message = format!("iilink!{}", metadata(state));
    for ip in targets {
        let _ = sock
            .send_to(message.as_bytes(), SocketAddr::new(ip, state.port))
            .await;
    }
}

/// This PC's address on each LAN, and the LAN's broadcast address.
fn lan_addrs() -> Vec<(Ipv4Addr, Ipv4Addr)> {
    let mut addrs: Vec<_> = if_addrs::get_if_addrs()
        .unwrap_or_default()
        .into_iter()
        .filter_map(|iface| match iface.addr {
            if_addrs::IfAddr::V4(v4)
                if !v4.ip.is_loopback() && !v4.ip.is_link_local() && !v4.ip.is_unspecified() =>
            {
                Some((v4.ip, broadcast_of(&v4)))
            }
            _ => None,
        })
        .collect();
    addrs.sort();
    addrs.dedup();
    addrs
}

#[cfg(windows)]
mod addresses {
    use std::ffi::c_void;
    use std::sync::Arc;

    use tokio::sync::Notify;
    use windows::Win32::Foundation::{BOOLEAN, HANDLE};
    use windows::Win32::NetworkManagement::IpHelper::{
        CancelMibChangeNotify2, MibAddInstance, MibDeleteInstance, NotifyUnicastIpAddressChange,
        MIB_NOTIFICATION_TYPE, MIB_UNICASTIPADDRESS_ROW,
    };
    use windows::Win32::Networking::WinSock::AF_INET;

    /// Watches until it is dropped.
    pub struct Watch {
        handle: HANDLE,
        /// What the callback points to.
        _moved: Arc<Notify>,
    }

    // The handle is only closed, which any thread may do.
    unsafe impl Send for Watch {}
    unsafe impl Sync for Watch {}

    impl Drop for Watch {
        fn drop(&mut self) {
            // Waits for a callback that is running, so none outlives `_moved`.
            let _ = unsafe { CancelMibChangeNotify2(self.handle) };
        }
    }

    /// Notifies `moved` when this PC gets or loses an IPv4 address.
    pub fn watch(moved: Arc<Notify>) -> Option<Watch> {
        let mut handle = HANDLE::default();
        let context = Arc::as_ptr(&moved) as *const c_void;
        let result = unsafe {
            NotifyUnicastIpAddressChange(
                AF_INET,
                Some(changed),
                Some(context),
                BOOLEAN(0),
                &mut handle,
            )
        };
        if result.is_err() {
            eprintln!("[discovery] cannot watch the network: {result:?}");
            return None;
        }
        Some(Watch {
            handle,
            _moved: moved,
        })
    }

    unsafe extern "system" fn changed(
        context: *const c_void,
        _row: *const MIB_UNICASTIPADDRESS_ROW,
        kind: MIB_NOTIFICATION_TYPE,
    ) {
        // A renewed lease only changes the address's lifetime.
        if kind == MibAddInstance || kind == MibDeleteInstance {
            (*(context as *const Notify)).notify_one();
        }
    }

    #[test]
    fn windows_takes_the_watch() {
        drop(watch(Arc::default()).unwrap());
    }
}

fn broadcast_of(v4: &if_addrs::Ifv4Addr) -> Ipv4Addr {
    v4.broadcast
        .unwrap_or_else(|| Ipv4Addr::from(u32::from(v4.ip) | !u32::from(v4.netmask)))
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
