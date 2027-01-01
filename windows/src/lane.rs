//! Fast Lane (`IIL1`) high-speed direct TLS file transfer (up to 16 GiB).
//!
//! Protocol (`PROTOCOL.md`, "Fast lane"):
//! - Phone connects to the link TCP port, writes `IIL1` in the clear, then TLS 1.3.
//! - Sends the 32-byte raw one-time token (issued via `{"t":"lane","id":N,"token":"<64 hex>"}`).
//! - Streams raw file bytes in order; server writes 1 byte (`0` = landed, `1` = failed) before close.
//!
//! `IIU1` opens the same lane for a file that comes over UDP (`lane_udp.rs`,
//! `docs/fast-lane-udp.md`); the TLS stream stays as its control channel and way back.

use std::collections::HashMap;
use std::fs::{self, File};
use std::io::Write;
use std::net::IpAddr;
use std::path::PathBuf;
use std::sync::atomic::{AtomicBool, Ordering};
use std::sync::{Arc, Mutex};
use std::time::{Duration, Instant};

use tokio::io::{AsyncReadExt, AsyncWriteExt};
use tokio::net::TcpStream;
use tokio::sync::mpsc;
use tokio_rustls::TlsAcceptor;

use crate::backend::PlatformBackend;
use crate::identity::random_hex;
use crate::lane_udp;
use crate::protocol::CmdErr;

pub const MAX_LANE_FILE_BYTES: u64 = 16 * 1024 * 1024 * 1024;
const TOKEN_TTL: Duration = Duration::from_secs(15);
const READ_IDLE_TIMEOUT: Duration = Duration::from_secs(20);

pub type Completion = (i64, Result<(), CmdErr>);

pub struct Upload {
    pub id: i64,
    pub name: String,
    pub purpose: String,
    pub target: String,
    pub expected_size: u64,
    pub part_path: PathBuf,
}

impl Upload {
    pub fn finish(&self, backend: &dyn PlatformBackend) -> Result<(), CmdErr> {
        if backend.is_locked() {
            return Err(CmdErr::Locked);
        }
        backend.on_file_received(&self.purpose, &self.target, &self.name, &self.part_path)
    }
}

impl Drop for Upload {
    fn drop(&mut self) {
        // On success the backend has already moved the file. On an early EOF,
        // revocation or cancellation this removes the abandoned partial copy.
        let _ = fs::remove_file(&self.part_path);
    }
}

struct LaneOffer {
    upload: Upload,
    expires_at: Instant,
    done: mpsc::Sender<Completion>,
    started: Arc<AtomicBool>,
}

impl LaneOffer {
    fn valid(&self) -> bool {
        !self.done.is_closed() && self.expires_at > Instant::now()
    }
}

/// A file on a lane whose outcome the phone still waits for.
pub struct Awaited {
    pub id: i64,
    expires_at: Instant,
    started: Arc<AtomicBool>,
}

impl Awaited {
    /// False once the token ran out unused: the phone found no way to the lane and gave up on it.
    pub fn open(&self) -> bool {
        self.started.load(Ordering::Acquire) || self.expires_at > Instant::now()
    }
}

#[derive(Default)]
pub struct LaneRegistry {
    offers: Mutex<HashMap<[u8; 32], LaneOffer>>,
}

impl LaneRegistry {
    pub fn arm_upload(
        &self,
        upload: Upload,
        done: mpsc::Sender<Completion>,
    ) -> Option<(String, Awaited)> {
        let mut offers = self.offers.lock().unwrap();
        offers.retain(|_, offer| offer.valid());
        if offers.len() >= 32 {
            return None;
        }
        let token = random_hex(32);
        let mut raw = [0u8; 32];
        hex::decode_to_slice(&token, &mut raw).ok()?;
        let awaited = Awaited {
            id: upload.id,
            expires_at: Instant::now() + TOKEN_TTL,
            started: Arc::default(),
        };
        offers.insert(
            raw,
            LaneOffer {
                upload,
                expires_at: awaited.expires_at,
                done,
                started: awaited.started.clone(),
            },
        );
        Some((token, awaited))
    }

    fn take(&self, token: &[u8; 32]) -> Option<LaneOffer> {
        self.offers
            .lock()
            .unwrap()
            .remove(token)
            .filter(LaneOffer::valid)
            .inspect(|offer| offer.started.store(true, Ordering::Release))
    }
}

/// Handles a raw TCP connection that started with the 4-byte `IIL1` or `IIU1` prefix.
pub async fn handle_lane_connection(
    mut stream: TcpStream,
    acceptor: TlsAcceptor,
    registry: Arc<LaneRegistry>,
    backend: Arc<dyn PlatformBackend>,
) {
    let mut prefix = [0u8; 4];
    if !matches!(
        tokio::time::timeout(READ_IDLE_TIMEOUT, stream.read_exact(&mut prefix)).await,
        Ok(Ok(_))
    ) || !matches!(&prefix, b"IIL1" | b"IIU1")
    {
        return;
    }
    let udp = &prefix == b"IIU1";
    let Ok(phone) = stream.peer_addr() else {
        return;
    };
    // Small messages both ways, which Nagle would hold back.
    let _ = stream.set_nodelay(udp);
    let Ok(Ok(mut tls)) = tokio::time::timeout(READ_IDLE_TIMEOUT, acceptor.accept(stream)).await
    else {
        return;
    };
    let mut token = [0u8; 32];
    if tokio::time::timeout(READ_IDLE_TIMEOUT, tls.read_exact(&mut token))
        .await
        .ok()
        .and_then(Result::ok)
        .is_none()
    {
        return;
    }

    let Some(offer) = registry.take(&token) else {
        let _ = tls.write_all(&[1u8]).await;
        return;
    };

    // The receiver belongs to the authenticated control session and is dropped
    // on disconnect, lock, or when sharing is disabled from either Windows UI.
    let result = tokio::select! {
        biased;
        _ = offer.done.closed() => Err(CmdErr::Disabled),
        result = async {
            if udp {
                receive_datagrams(&mut tls, phone.ip(), &offer.upload, backend.as_ref()).await
            } else {
                receive_file_bytes(&mut tls, &offer.upload, backend.as_ref()).await
            }
        } => result,
    };
    let status_byte = if result.is_ok() { 0u8 } else { 1u8 };
    let _ = tls.write_all(&[status_byte]).await;
    let _ = tls.shutdown().await;
    let _ = offer.done.send((offer.upload.id, result)).await;
}

async fn receive_file_bytes(
    tls: &mut tokio_rustls::server::TlsStream<TcpStream>,
    upload: &Upload,
    backend: &dyn PlatformBackend,
) -> Result<(), CmdErr> {
    if backend.is_locked() {
        return Err(CmdErr::Locked);
    }
    let file = File::create_new(&upload.part_path).map_err(|_| CmdErr::Write)?;
    receive_rest(tls, file, upload.expected_size, upload, backend).await
}

/// The last `remaining` bytes of the file, in order on the lane itself.
async fn receive_rest(
    tls: &mut tokio_rustls::server::TlsStream<TcpStream>,
    mut file: File,
    mut remaining: u64,
    upload: &Upload,
    backend: &dyn PlatformBackend,
) -> Result<(), CmdErr> {
    let mut buf = vec![0u8; 128 * 1024];
    while remaining > 0 {
        let len = buf.len().min(remaining as usize);
        let Ok(Ok(n)) = tokio::time::timeout(READ_IDLE_TIMEOUT, tls.read(&mut buf[..len])).await
        else {
            return Err(CmdErr::Write);
        };
        if n == 0 {
            return Err(CmdErr::Write);
        }
        if backend.is_locked() {
            return Err(CmdErr::Locked);
        }
        file.write_all(&buf[..n]).map_err(|_| CmdErr::Write)?;
        remaining -= n as u64;
    }
    drop(file);
    upload.finish(backend)
}

/// Stops the datagrams' thread when the transfer is dropped (disabled, locked, unpaired).
struct StopOnDrop(Arc<AtomicBool>);

impl Drop for StopOnDrop {
    fn drop(&mut self) {
        self.0.store(true, Ordering::Relaxed);
    }
}

/// `IIU1`: the phone's UDP port, our port and keys, then the file in datagrams. If the phone
/// gives up on UDP it says from which byte the rest follows on the lane.
async fn receive_datagrams(
    tls: &mut tokio_rustls::server::TlsStream<TcpStream>,
    phone: IpAddr,
    upload: &Upload,
    backend: &dyn PlatformBackend,
) -> Result<(), CmdErr> {
    if backend.is_locked() {
        return Err(CmdErr::Locked);
    }
    let mut port = [0u8; 2];
    let Ok(Ok(_)) = tokio::time::timeout(READ_IDLE_TIMEOUT, tls.read_exact(&mut port)).await else {
        return Err(CmdErr::Write);
    };
    let file = File::create_new(&upload.part_path).map_err(|_| CmdErr::Write)?;
    let lane = lane_udp::Lane::open(phone, u16::from_be_bytes(port))
        .and_then(|lane| Ok((lane.offer()?, lane)));
    // Port 0: no UDP here, the phone sends everything on the lane.
    let offer = lane.as_ref().map_or([0; lane_udp::OFFER_LEN], |l| l.0);
    tls.write_all(&offer).await.map_err(|_| CmdErr::Write)?;
    tls.flush().await.map_err(|_| CmdErr::Write)?;

    let mut resume = [0u8; 8];
    let mut resumed = 0;
    let (file, written) = match lane {
        Err(_) => (file, 0),
        Ok((_, lane)) => {
            let stop = StopOnDrop(Arc::new(AtomicBool::new(false)));
            let receiving = lane.receive(file, upload.expected_size, stop.0.clone());
            tokio::pin!(receiving);
            let landed = loop {
                tokio::select! {
                    landed = &mut receiving => break landed,
                    read = tls.read(&mut resume[resumed..]), if resumed < resume.len() => match read {
                        Ok(n) if n > 0 => {
                            resumed += n;
                            if resumed == resume.len() {
                                stop.0.store(true, Ordering::Relaxed);
                            }
                        }
                        // The phone closed: nothing more will come either way.
                        _ => return Err(CmdErr::Write),
                    },
                }
            };
            let landed = landed.map_err(|_| CmdErr::Write)?;
            (landed.file, landed.written)
        }
    };
    if backend.is_locked() {
        return Err(CmdErr::Locked);
    }
    if written == upload.expected_size {
        drop(file);
        return upload.finish(backend);
    }

    let Ok(Ok(_)) =
        tokio::time::timeout(READ_IDLE_TIMEOUT, tls.read_exact(&mut resume[resumed..])).await
    else {
        return Err(CmdErr::Write);
    };
    // The phone resumes from the last answer it heard, so some of it is here already.
    let mut known = written
        .checked_sub(u64::from_be_bytes(resume))
        .ok_or(CmdErr::Write)?;
    let mut skipped = vec![0u8; 64 * 1024];
    while known > 0 {
        let len = skipped.len().min(known as usize);
        let Ok(Ok(n @ 1..)) =
            tokio::time::timeout(READ_IDLE_TIMEOUT, tls.read(&mut skipped[..len])).await
        else {
            return Err(CmdErr::Write);
        };
        known -= n as u64;
    }
    receive_rest(tls, file, upload.expected_size - written, upload, backend).await
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn arm_and_take_consumes_token_once() {
        let reg = LaneRegistry::default();
        let (done, receiver) = mpsc::channel(1);
        let arm = || {
            let upload = Upload {
                id: 1,
                name: "a.bin".into(),
                purpose: "share".into(),
                target: "downloads".into(),
                expected_size: 1024,
                part_path: std::env::temp_dir().join(random_hex(16)),
            };
            let (token, file) = reg.arm_upload(upload, done.clone()).unwrap();
            let mut raw = [0u8; 32];
            hex::decode_to_slice(token, &mut raw).unwrap();
            (raw, file)
        };
        let (token, mut used) = arm();
        assert!(reg.take(&token).is_some());
        assert!(reg.take(&token).is_none());
        // Only a token nobody used in time ends the wait for the file.
        let (_, mut unused) = arm();
        assert!(used.open() && unused.open());
        used.expires_at = Instant::now();
        unused.expires_at = Instant::now();
        assert!(used.open() && !unused.open());
        let (revoked, _) = arm();
        drop(receiver);
        assert!(reg.take(&revoked).is_none());
    }
}
