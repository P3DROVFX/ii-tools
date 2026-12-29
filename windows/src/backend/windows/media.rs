//! Phase 1: Windows Global System Media Transport Controls (GSMTC).
//!
//! Planned WinRT APIs:
//! - `GlobalSystemMediaTransportControlsSessionManager::RequestAsync`
//! - `CurrentSessionChanged`, `MediaPropertiesChanged`, `PlaybackInfoChanged`, `TimelinePropertiesChanged`
//! - `TryPlayAsync`, `TryPauseAsync`, `TryTogglePlayPauseAsync`, `TrySkipNextAsync`, `TrySkipPreviousAsync`, `TryChangePlaybackPositionAsync`

use crate::protocol::{CmdErr, PcMediaState};

pub struct MediaController;

impl MediaController {
    pub fn new() -> Self {
        Self
    }

    pub fn snapshot(&self) -> Option<PcMediaState> {
        None
    }

    pub fn command(&self, _op: &str, _value: Option<i64>) -> Result<(), CmdErr> {
        Err(CmdErr::Unsupported)
    }
}
