use std::fs;
use std::path::{Path, PathBuf};
use std::sync::Arc;
use std::time::{SystemTime, UNIX_EPOCH};

use rcgen::{CertificateParams, KeyPair, PKCS_ECDSA_P256_SHA256};
use ring::digest::{digest, SHA256};
use ring::rand::{SecureRandom, SystemRandom};
use rustls::pki_types::{CertificateDer, PrivateKeyDer, PrivatePkcs8KeyDer};
use rustls::ServerConfig;
use serde::{Deserialize, Serialize};

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct Peer {
    pub id: String,
    pub name: String,
    pub model: String,
    pub token_hash: String,
    pub paired_at: u64,
    pub last_seen: u64,
}

pub struct Identity {
    pub state_dir: PathBuf,
    pub fingerprint: String,
    pub tls_config: Arc<ServerConfig>,
}

impl Identity {
    pub fn load_or_create(state_dir: &Path) -> Result<Self, Box<dyn std::error::Error>> {
        fs::create_dir_all(state_dir)?;
        let cert_path = state_dir.join("cert.der");
        let key_path = state_dir.join("key.der");

        let (cert_der, key_der) = if cert_path.exists() && key_path.exists() {
            (fs::read(&cert_path)?, fs::read(&key_path)?)
        } else {
            let key_pair = KeyPair::generate_for(&PKCS_ECDSA_P256_SHA256)?;
            let mut params = CertificateParams::new(vec!["ii-tools-windows".to_string()])?;
            params
                .distinguished_name
                .push(rcgen::DnType::CommonName, "ii tools Windows");
            let cert = params.self_signed(&key_pair)?;
            let cert_bytes = cert.der().to_vec();
            let key_bytes = key_pair.serialize_der();
            fs::write(&cert_path, &cert_bytes)?;
            fs::write(&key_path, &key_bytes)?;
            (cert_bytes, key_bytes)
        };

        let fp = hex::encode(digest(&SHA256, &cert_der).as_ref());
        let cert_chain = vec![CertificateDer::from(cert_der)];
        let priv_key = PrivateKeyDer::Pkcs8(PrivatePkcs8KeyDer::from(key_der));

        #[allow(deprecated)]
        let provider = Arc::new(rustls::crypto::ring::default_provider());
        let tls = ServerConfig::builder_with_provider(provider)
            .with_safe_default_protocol_versions()?
            .with_no_client_auth()
            .with_single_cert(cert_chain, priv_key)?;

        Ok(Self {
            state_dir: state_dir.to_path_buf(),
            fingerprint: fp,
            tls_config: Arc::new(tls),
        })
    }

    pub fn load_peers(&self) -> Vec<Peer> {
        let path = self.state_dir.join("peers.json");
        fs::read_to_string(path)
            .ok()
            .and_then(|s| serde_json::from_str(&s).ok())
            .unwrap_or_default()
    }

    pub fn save_peers(&self, peers: &[Peer]) -> std::io::Result<()> {
        let path = self.state_dir.join("peers.json");
        let tmp = self.state_dir.join("peers.json.tmp");
        let json = serde_json::to_string_pretty(peers)?;
        fs::write(&tmp, json)?;
        fs::rename(tmp, path)
    }
}

pub fn random_hex(bytes: usize) -> String {
    let rng = SystemRandom::new();
    let mut buf = vec![0u8; bytes];
    rng.fill(&mut buf).expect("OS CSPRNG unavailable");
    hex::encode(buf)
}

pub fn sha256_hex(input: &str) -> String {
    hex::encode(digest(&SHA256, input.as_bytes()).as_ref())
}

pub fn constant_time_eq(a: &str, b: &str) -> bool {
    if a.len() != b.len() {
        return false;
    }
    let mut diff = 0u8;
    for (x, y) in a.bytes().zip(b.bytes()) {
        diff |= x ^ y;
    }
    diff == 0
}

pub fn now_ms() -> u64 {
    SystemTime::now()
        .duration_since(UNIX_EPOCH)
        .map(|d| d.as_millis() as u64)
        .unwrap_or(0)
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn token_hash_and_constant_time_eq() {
        let tok = random_hex(32);
        let hash = sha256_hex(&tok);
        assert_eq!(tok.len(), 64);
        assert_eq!(hash.len(), 64);
        assert!(constant_time_eq(&hash, &sha256_hex(&tok)));
        assert!(!constant_time_eq(&hash, &sha256_hex("other")));
    }
}
