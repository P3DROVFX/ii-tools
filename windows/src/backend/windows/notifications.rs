//! Phase 1: Phone notifications & Live Updates on Windows 11.
//!
//! Planned WinRT APIs:
//! - `Windows::UI::Notifications::ToastNotificationManager` (native toast popups with image, action buttons, and `ToastTextBox` quick reply)
//! - Bidirectional dismissal via `ToastNotificationHistory::Remove` + `ToastNotification::Dismissed`
//! - Live Updates (`iilive1` / `live`) rendered in the Windows companion panel or silently updated via `Tag`/`Group`.

use crate::protocol::PhoneNotification;

pub struct NotificationController;

impl NotificationController {
    pub fn new() -> Self {
        Self
    }

    pub fn show(&self, _notif: PhoneNotification) {}

    pub fn dismiss(&self, _key: &str) {}
}
