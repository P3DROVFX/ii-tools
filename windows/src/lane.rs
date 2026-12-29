//! Fast Lane (`IIL1`) high-speed direct TLS file transfer (up to 16 GiB).
//!
//! Protocol (`PROTOCOL.md`, "Fast lane"):
//! - Phone connects to the link TCP port, writes `IIL1` in the clear, then TLS 1.3.
//! - Sends the 32-byte raw one-time token (issued via `{"t":"lane","id":N,"token":"<64 hex>"}`).
//! - Streams raw file bytes in order; server writes 1 byte (`0` = landed, `1` = failed) before close.

use std::collections::HashMap;
use std::fs::{self, File};
use std::io::Write;
use std::path::PathBuf;
use std::sync::Arc;
use std::time::{Duration, Instant};

use tokio::io::{AsyncReadExt, AsyncWriteExt};
use tokio::net::TcpStream;
use tokio::sync::{oneshot, Mutex};
use tokio_rustls::TlsAcceptor;

use crate::backend::PlatformBackend;
use crate::identity::random_hex;
use crate::protocol::CmdErr;

pub const MAX_LANE_FILE_BYTES: u64 = 16 * 1024 * 1024 * 1024;
const TOKEN_TTL: Duration = Duration::from_secs(15);
const READ_IDLE_TIMEOUT: Duration = Duration::from_secs(20);

pub struct LaneOffer {
    pub name: String,
    pub purpose: String,
    pub target: String,
    pub expected_size: u64,
    pub part_path: PathBuf,
    pub expires_at: Instant,
    pub done: oneshot::Sender<Result<(), CmdErr>>,
}

pub struct LaneRegistry {
    offers: Mutex<HashMap<[u8; 32], LaneOffer>>,
}

impl LaneRegistry {
    pub fn new() -> Self {
        Self {
            offers: Mutex::new(HashMap::new()),
        }
    }

    /// Registers a 15-second one-time upload offer and returns `(hex_token, completion_rx)`.
    pub async fn arm_upload(
        &self,
        name: String,
        purpose: String,
        target: String,
        expected_size: u64,
        part_path: PathBuf,
    ) -> (String, oneshot::Receiver<Result<(), CmdErr>>) {
        let hex_token = random_hex(32);
        let mut raw = [0u8; 32];
        let _ = hex::decode_to_slice(&hex_token, &mut raw);
        let (tx, rx) = oneshot::channel();
        let now = Instant::now();
        let mut guard = self.offers.lock().await;
        guard.retain(|_, v| v.expires_at > now);
        guard.insert(
            raw,
            LaneOffer {
                name,
                purpose,
                target,
                expected_size,
                part_path,
                expires_at: now + TOKEN_TTL,
                done: tx,
            },
        );
        (hex_token, rx)
    }

    async fn take(&self, token: &[u8; 32]) -> Option<LaneOffer> {
        let now = Instant::now();
        let mut guard = self.offers.lock().await;
        let offer = guard.remove(token)?;
        if offer.expires_at < now {
            return None;
        }
        Some(offer)
    }
}

/// Handles a raw TCP connection that started with the 4-byte `IIL1` prefix.
pub async fn handle_lane_connection(
    mut stream: TcpStream,
    acceptor: TlsAcceptor,
    registry: Arc<LaneRegistry>,
    backend: Arc<dyn PlatformBackend>,
) {
    let mut prefix = [0u8; 4];
    if stream.read_exact(&mut prefix).await.is_err() || &prefix != b"IIL1" {
        return;
    }
    let Ok(mut tls) = acceptor.accept(stream).await else {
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

    let Some(offer) = registry.take(&token).await else {
        let _ = tls.write_all(&[1u8]).await;
        return;
    };

    let result = receive_file_bytes(&mut tls, &offer, backend.as_ref()).await;
    let status_byte = if result.is_ok() { 0u8 } else { 1u8 };
    let _ = tls.write_all(&[status_byte]).await;
    let _ = tls.shutdown().await;
    let _ = offer.done.send(result);
}

async fn receive_file_bytes(
    tls: &mut tokio_rustls::server::TlsStream<TcpStream>,
    offer: &LaneOffer,
    backend: &dyn PlatformBackend,
) -> Result<(), CmdErr> {
    if let Some(parent) = offer.part_path.parent() {
        let _ = fs::create_dir_all(parent);
    }
    let mut file = File::create(&offer.part_path).map_err(|_| CmdErr::Write)?;
    let mut buf = vec![0u8; 1024 * 1024];
    let mut received = 0u64;

    while received < offer.expected_size {
        let remaining = (offer.expected_size - received) as usize;
        let to_read = remaining.min(buf.len());
        let n = match tokio::time::timeout(READ_IDLE_TIMEOUT, tls.read(&mut buf[..to_read])).await {
            Ok(Ok(0)) => {
                let _ = fs::remove_file(&offer.part_path);
                return Err(CmdErr::Write);
            }
            Ok(Ok(n)) => n,
            _ => {
                let _ = fs::remove_file(&offer.part_path);
                return Err(CmdErr::Write);
            }
        };
        if file.write_all(&buf[..n]).is_err() {
            let _ = fs::remove_file(&offer.part_path);
            return Err(CmdErr::Write);
        }
        received += n as u64;
    }
    drop(file);

    let res = backend.on_file_received(&offer.purpose, &offer.target, &offer.name, &offer.part_path);
    if res.is_err() {
        let _ = fs::remove_file(&offer.part_path);
    }
    res
}

#[cfg(test)]
mod tests {
    use super::*;

    #[tokio::test]
    async fn arm_and_take_consumes_token_once() {
        let reg = LaneRegistry::new();
        let (hex_tok, _rx) = reg
            .arm_upload(
                "a.bin".into(),
                "share".into(),
                "downloads".into(),
                1024,
                PathBuf::from("/tmp/nonexistent.part"),
            )
            .await;
        let mut raw = [0u8; 32];
        hex::decode_to_slice(&hex_tok, &mut raw).unwrap();
        assert!(reg.take(&raw).await.is_some());
        assert!(reg.take(&raw).await.is_none());
    }
}
