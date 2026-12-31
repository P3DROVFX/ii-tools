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

use crate::store;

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

        if cert_path.exists() && key_path.exists() {
            let (cert, key) = (fs::read(&cert_path)?, fs::read(&key_path)?);
            match Self::from_der(state_dir, cert, key) {
                Ok(identity) => return Ok(identity),
                Err(e) => eprintln!("[identity] damaged certificate or key: {e}"),
            }
        }
        // Phones trust this PC by its certificate, so with a new one they have to pair again.
        store::set_aside(&cert_path);
        store::set_aside(&key_path);
        store::set_aside(&state_dir.join("peers.json"));

        let key_pair = KeyPair::generate_for(&PKCS_ECDSA_P256_SHA256)?;
        let mut params = CertificateParams::new(vec!["ii-tools-windows".to_string()])?;
        params
            .distinguished_name
            .push(rcgen::DnType::CommonName, "ii tools Windows");
        let cert = params.self_signed(&key_pair)?.der().to_vec();
        let key = key_pair.serialize_der();
        store::replace(&cert_path, &cert)?;
        store::replace(&key_path, &key)?;
        Self::from_der(state_dir, cert, key)
    }

    fn from_der(
        state_dir: &Path,
        cert_der: Vec<u8>,
        key_der: Vec<u8>,
    ) -> Result<Self, Box<dyn std::error::Error>> {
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

    pub fn load_peers(&self) -> std::io::Result<Vec<Peer>> {
        let path = self.state_dir.join("peers.json");
        let saved = store::load(&path, |data| serde_json::from_slice(data).ok())?;
        Ok(saved.unwrap_or_default())
    }

    pub fn save_peers(&self, peers: &[Peer]) -> std::io::Result<()> {
        store::save(
            &self.state_dir.join("peers.json"),
            &serde_json::to_vec_pretty(peers)?,
        )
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

    #[test]
    fn damaged_identity_files_recover() {
        let dir = std::env::temp_dir().join(format!("ii-identity-{}", random_hex(6)));
        let first = Identity::load_or_create(&dir).unwrap();
        let peer = |id: &str| Peer {
            id: id.into(),
            name: "Phone".into(),
            model: String::new(),
            token_hash: sha256_hex("t"),
            paired_at: 1,
            last_seen: 1,
        };
        first.save_peers(&[peer("a")]).unwrap();

        // The phones survive a damaged list, and the certificate stays the same.
        fs::write(dir.join("peers.json"), "").unwrap();
        let again = Identity::load_or_create(&dir).unwrap();
        assert_eq!(again.fingerprint, first.fingerprint);
        assert_eq!(again.load_peers().unwrap().len(), 1);

        // Unpairing also takes the phone out of the copy.
        again.save_peers(&[]).unwrap();
        fs::write(dir.join("peers.json"), "").unwrap();
        assert!(again.load_peers().unwrap().is_empty());

        // A new certificate starts with no phones: the old ones don't trust it.
        fs::write(dir.join("cert.der"), "").unwrap();
        let new = Identity::load_or_create(&dir).unwrap();
        assert_ne!(new.fingerprint, first.fingerprint);
        assert!(new.load_peers().unwrap().is_empty());
        assert_eq!(
            Identity::load_or_create(&dir).unwrap().fingerprint,
            new.fingerprint
        );

        // The same when one of the two files is gone.
        for gone in ["cert.der", "key.der"] {
            let old = Identity::load_or_create(&dir).unwrap();
            old.save_peers(&[peer("b")]).unwrap();
            fs::remove_file(dir.join(gone)).unwrap();
            let new = Identity::load_or_create(&dir).unwrap();
            assert_ne!(new.fingerprint, old.fingerprint);
            assert!(new.load_peers().unwrap().is_empty(), "without {gone}");
        }
        fs::remove_dir_all(dir).unwrap();
    }
}
