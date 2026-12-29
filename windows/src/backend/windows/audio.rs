//! Phase 1: WASAPI / Core Audio integration.
//!
//! Planned Win32 COM interfaces:
//! - `IMMDeviceEnumerator` / `IMMNotificationClient` (output & input endpoints, default changes)
//! - `IAudioEndpointVolume` (master volume & mute)
//! - `IAudioSessionManager2` / `ISimpleAudioVolume` (per-app volume & mute)
//! - Stable `HashMap<String, i32>` mapping endpoint/session GUIDs to `iilink/1` integer node IDs.

use crate::protocol::{AudioState, CmdErr};

pub struct AudioController;

impl AudioController {
    pub fn new() -> Self {
        Self
    }

    pub fn snapshot(&self) -> Option<AudioState> {
        None
    }

    pub fn set_volume(&self, _id: i32, _vol: f32) -> Result<(), CmdErr> {
        Err(CmdErr::Unsupported)
    }

    pub fn set_mute(&self, _id: i32, _mute: bool) -> Result<(), CmdErr> {
        Err(CmdErr::Unsupported)
    }

    pub fn set_default_device(&self, _id: i32) -> Result<(), CmdErr> {
        Err(CmdErr::Unsupported)
    }
}
