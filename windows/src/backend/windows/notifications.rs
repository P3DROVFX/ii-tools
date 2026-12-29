//! Phase 1: Phone notifications on Windows 11 via WinRT `ToastNotificationManager`.

use windows::core::HSTRING;
use windows::Data::Xml::Dom::XmlDocument;
use windows::UI::Notifications::{ToastNotification, ToastNotificationManager};

use crate::identity::sha256_hex;
use crate::protocol::PhoneNotification;

const APP_ID: &str = "dev.ii.tools.windows";
const GROUP: &str = "iilink";

pub struct NotificationController;

impl NotificationController {
    pub fn new() -> Self {
        Self
    }

    pub fn show(&self, notif: PhoneNotification) {
        let app = xml_escape(&notif.app);
        let title = xml_escape(&notif.title);
        let text = xml_escape(&notif.text);
        let xml_str = format!(
            r#"<toast><visual><binding template="ToastGeneric"><text>{app}</text><text>{title}</text><text>{text}</text></binding></visual></toast>"#
        );

        let Ok(doc) = XmlDocument::new() else { return };
        if doc.LoadXml(&HSTRING::from(xml_str)).is_err() {
            return;
        }
        let Ok(toast) = ToastNotification::CreateToastNotification(&doc) else {
            return;
        };
        let tag = toast_tag(&notif.key);
        let _ = toast.SetTag(&HSTRING::from(tag));
        let _ = toast.SetGroup(&HSTRING::from(GROUP));

        if let Ok(notifier) =
            ToastNotificationManager::CreateToastNotifierWithId(&HSTRING::from(APP_ID))
        {
            let _ = notifier.Show(&toast);
        }
    }

    pub fn dismiss(&self, key: &str) {
        let tag = toast_tag(key);
        if let Ok(history) = ToastNotificationManager::History() {
            let _ = history.RemoveGroupedTagWithId(
                &HSTRING::from(tag),
                &HSTRING::from(GROUP),
                &HSTRING::from(APP_ID),
            );
        }
    }
}

/// Windows Toast tags are limited to 16 characters; hash the Android notification key.
fn toast_tag(key: &str) -> String {
    sha256_hex(key)[..16].to_string()
}

fn xml_escape(input: &str) -> String {
    input
        .replace('&', "&amp;")
        .replace('<', "&lt;")
        .replace('>', "&gt;")
        .replace('"', "&quot;")
        .replace('\'', "&apos;")
}
