//! Phone state is scoped to the paired device. A notification key alone isn't
//! unique across phones, and a replacement socket may precede the old one's EOF.
use std::collections::HashMap;
use std::sync::atomic::{AtomicU64, Ordering};
use std::sync::{Arc, Mutex};

use serde_json::{json, Value};
use tokio::sync::mpsc;

use crate::identity::sha256_hex;
#[cfg(windows)]
use crate::identity::Peer;
use crate::protocol::PhoneNotification;
use crate::server::ServerState;
use crate::settings::Feature;

/// Messages waiting for a phone's socket. Dismissing all sends one for each notification.
const OUTGOING: usize = 2 * MAX_NOTIFICATIONS;
const MAX_NOTIFICATIONS: usize = 60;

struct Connection {
    quiet: bool,
    number: u64,
    outgoing: mpsc::Sender<Value>,
}

#[derive(Default)]
struct Phone {
    connection: Option<Connection>,
    notifications: Vec<PhoneNotification>,
    live: Vec<Value>,
    status: Value,
    players: Vec<Value>,
}

#[derive(Default)]
pub struct Devices {
    next: AtomicU64,
    phones: Mutex<HashMap<String, Phone>>,
}

pub struct Session {
    pub number: u64,
    pub id: String,
    state: Arc<ServerState>,
}

impl Drop for Session {
    fn drop(&mut self) {
        self.state.screens.stop(Some(self.number), false);
        let mut phones = self.state.devices.phones.lock().unwrap();
        if let Some(phone) = phones.get_mut(&self.id) {
            if phone
                .connection
                .as_ref()
                .is_some_and(|c| c.number == self.number)
            {
                phone.connection = None;
                phone.live.clear();
                phone.players.clear();
                phone.status = Value::Null;
            }
        }
        drop(phones);
        self.state.devices.refresh_watchers(&self.state);
        self.state.changed();
    }
}

impl Session {
    pub fn set_quiet(&self, quiet: bool) {
        let mut phones = self.state.devices.phones.lock().unwrap();
        if let Some(c) = phones.get_mut(&self.id).and_then(|p| p.connection.as_mut()) {
            if c.number == self.number && c.quiet != quiet {
                c.quiet = quiet;
                drop(phones);
                self.state.devices.refresh_watchers(&self.state);
            }
        }
    }

    pub fn commands(&self) -> Option<mpsc::Sender<Value>> {
        let phones = self.state.devices.phones.lock().unwrap();
        let conn = phones.get(&self.id)?.connection.as_ref()?;
        (conn.number == self.number).then(|| conn.outgoing.clone())
    }

    /// Only send a Windows toast for a new event. A full list after each hello
    /// is a snapshot and replaying it would spam the notification center.
    pub fn update(&self, message: &Value) {
        let mut phones = self.state.devices.phones.lock().unwrap();
        let Some(phone) = phones.get_mut(&self.id) else {
            return;
        };
        if phone.connection.as_ref().map(|c| c.number) != Some(self.number) {
            return;
        }
        let settings = self.state.settings.borrow();
        match message["t"].as_str().unwrap_or("") {
            "notif" if settings.enabled(Feature::Notifications) => {
                let Ok(n) = serde_json::from_value::<PhoneNotification>(message["n"].clone())
                else {
                    return;
                };
                phone.notifications.retain(|x| x.key != n.key);
                phone.notifications.insert(0, n.clone());
                phone.notifications.truncate(MAX_NOTIFICATIONS);
                self.state
                    .backend
                    .on_phone_notification(tag(&self.id, &n.key), &n);
            }
            "notifs" if settings.enabled(Feature::Notifications) => {
                let Some(list) = message["list"].as_array() else {
                    return;
                };
                let items: Vec<PhoneNotification> = list
                    .iter()
                    .take(MAX_NOTIFICATIONS)
                    .filter_map(|n| serde_json::from_value(n.clone()).ok())
                    .collect();
                for old in &phone.notifications {
                    if !items.iter().any(|n| n.key == old.key) {
                        self.state
                            .backend
                            .on_phone_notification_dismissed(&tag(&self.id, &old.key));
                    }
                }
                phone.notifications = items;
            }
            "notifGone" if settings.enabled(Feature::Notifications) => {
                let Some(key) = message["key"].as_str() else {
                    return;
                };
                phone.notifications.retain(|n| n.key != key);
                self.state
                    .backend
                    .on_phone_notification_dismissed(&tag(&self.id, key));
            }
            "live" if settings.enabled(Feature::Notifications) => {
                let p = &message["p"];
                let Some(id) = p["id"].as_str() else { return };
                phone.live.retain(|n| n["id"] != id);
                let title = p["title"]
                    .as_str()
                    .filter(|t| !t.is_empty())
                    .or_else(|| p["crit"].as_str())
                    .or_else(|| p["lines"][0].as_str());
                let text = p["text"]
                    .as_str()
                    .filter(|t| !t.is_empty())
                    .or_else(|| p["sub"].as_str())
                    .or_else(|| p["lines"][1].as_str());
                phone.live.insert(
                    0,
                    json!({"id":id,"app":p["app"],"title":title,
                    "text":text,"progress":p["progress"],"max":p["max"]}),
                );
                phone.live.truncate(16);
            }
            "liveGone" => phone.live.retain(|n| n["id"] != message["id"]),
            "status" if settings.enabled(Feature::Phone) => {
                phone.status = json!({"battery":message["battery"]["level"],
                    "charging":message["battery"]["charging"], "network":message["net"]["type"]});
            }
            "media" if settings.enabled(Feature::Phone) => {
                let Some(source) = message["source"].as_str() else {
                    return;
                };
                phone.players.retain(|m| m["source"] != source);
                phone.players.insert(0, json!({"source":source, "app":message["app"],
                    "title":message["title"], "artist":message["artist"], "playing":message["playing"],
                    "canNext":message["canNext"], "canPrevious":message["canPrevious"],
                    "canPlay":message["canPlay"], "canPause":message["canPause"]}));
                phone.players.truncate(8);
            }
            "mediaGone" => phone.players.retain(|m| m["source"] != message["source"]),
            _ => return,
        }
        drop(phones);
        self.state.changed();
    }
}

fn tag(id: &str, key: &str) -> String {
    // Windows toast tags have a 16 character limit.
    sha256_hex(&format!("{id}:{key}"))[..16].to_string()
}

impl Devices {
    pub fn connected(&self, id: &str) -> bool {
        let phones = self.phones.lock().unwrap();
        phones.get(id).is_some_and(|p| p.connection.is_some())
    }

    pub fn refresh_watchers(&self, state: &ServerState) {
        let phones = self.phones.lock().unwrap();
        let connected = phones.values().any(|p| p.connection.is_some());
        let foreground = phones
            .values()
            .any(|p| p.connection.as_ref().is_some_and(|c| !c.quiet));
        drop(phones);
        state
            .backend
            .set_watchers(&state.settings.borrow(), connected, foreground);
    }

    pub fn connect(&self, state: Arc<ServerState>, id: String) -> (Session, mpsc::Receiver<Value>) {
        let number = self.next.fetch_add(1, Ordering::Relaxed);
        let (outgoing, rx) = mpsc::channel(OUTGOING);
        let mut phones = self.phones.lock().unwrap();
        let phone = phones.entry(id.clone()).or_default();
        if let Some(previous) = phone.connection.replace(Connection {
            number,
            outgoing,
            quiet: false,
        }) {
            state.screens.stop(Some(previous.number), false);
        }
        drop(phones);
        self.refresh_watchers(&state);
        state.changed();
        (Session { number, id, state }, rx)
    }

    pub fn forget(&self, state: &ServerState, id: &str) {
        if let Some(phone) = self.phones.lock().unwrap().remove(id) {
            if let Some(c) = phone.connection {
                let _ = c.outgoing.try_send(json!({"t":"unpaired"}));
                state.screens.stop(Some(c.number), false);
            }
            for n in phone.notifications {
                state
                    .backend
                    .on_phone_notification_dismissed(&tag(id, &n.key));
            }
        }
        self.refresh_watchers(state);
        state.changed();
    }

    #[cfg(any(windows, test))]
    pub fn clear(&self, state: &ServerState, feature: Feature) {
        for (id, phone) in self.phones.lock().unwrap().iter_mut() {
            if feature == Feature::Notifications {
                for n in phone.notifications.drain(..) {
                    state
                        .backend
                        .on_phone_notification_dismissed(&tag(id, &n.key));
                }
                phone.live.clear();
            } else if feature == Feature::Phone {
                phone.status = Value::Null;
                phone.players.clear();
            }
        }
    }

    #[cfg(any(windows, test))]
    pub fn dismiss(&self, state: &ServerState, id: &str, key: &str) -> bool {
        let mut phones = self.phones.lock().unwrap();
        let Some(phone) = phones.get_mut(id) else {
            return false;
        };
        let Some(c) = phone.connection.as_ref() else {
            return false;
        };
        if !phone.notifications.iter().any(|n| n.key == key)
            || c.outgoing
                .try_send(json!({"t":"notifAct","key":key,"a":"dismiss"}))
                .is_err()
        {
            return false;
        }
        phone.notifications.retain(|n| n.key != key);
        state.backend.on_phone_notification_dismissed(&tag(id, key));
        state.changed();
        true
    }

    #[cfg(windows)]
    pub fn media_command(&self, id: &str, source: &str, action: &str) -> bool {
        let phones = self.phones.lock().unwrap();
        let Some(phone) = phones.get(id) else {
            return false;
        };
        let Some(c) = phone.connection.as_ref() else {
            return false;
        };
        matches!(action, "play" | "pause" | "next" | "previous")
            && phone.players.iter().any(|p| p["source"] == source)
            && c.outgoing
                .try_send(json!({"t":"mediaCmd","source":source,"a":action}))
                .is_ok()
    }

    #[cfg(windows)]
    pub fn snapshot(&self, peers: &[Peer], mirror: Option<u64>) -> Vec<Value> {
        let phones = self.phones.lock().unwrap();
        let empty = Phone::default();
        peers
            .iter()
            .map(|peer| {
                let phone = phones.get(&peer.id).unwrap_or(&empty);
                let player = phone
                    .players
                    .iter()
                    .find(|m| m["playing"] == true)
                    .or_else(|| phone.players.first());
                json!({
                    "id":peer.id, "name":peer.name, "model":peer.model, "lastSeen":peer.last_seen,
                    "connected":phone.connection.is_some(), "status":phone.status, "player":player,
                    "mirroring":phone.connection.as_ref().is_some_and(|c| Some(c.number) == mirror),
                    "notifications":phone.notifications, "live":phone.live,
                })
            })
            .collect()
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::backend::StubBackend;
    use crate::identity::{random_hex, Identity};

    #[tokio::test]
    async fn every_notification_can_be_dismissed_at_once() {
        let dir = std::env::temp_dir().join(format!("ii-devices-{}", random_hex(6)));
        let identity = Identity::load_or_create(&dir).unwrap();
        let state =
            ServerState::new("PC".into(), 0, identity, Arc::new(StubBackend::new())).unwrap();
        let (session, mut sent) = state.devices.connect(state.clone(), "phone".into());
        for i in 0..MAX_NOTIFICATIONS {
            let n = json!({"key":i.to_string(),"pkg":"a","app":"A","title":"","text":"","time":1});
            session.update(&json!({"t":"notif","n":n}));
        }
        // The window sends them all before the socket gets a turn.
        for i in 0..MAX_NOTIFICATIONS {
            assert!(state.devices.dismiss(&state, "phone", &i.to_string()));
        }
        for i in 0..MAX_NOTIFICATIONS {
            assert_eq!(sent.recv().await.unwrap()["key"], i.to_string());
        }
        drop(session);
        std::fs::remove_dir_all(dir).unwrap();
    }
}
