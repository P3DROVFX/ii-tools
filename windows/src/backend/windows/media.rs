//! Phase 1: Windows Global System Media Transport Controls (GSMTC).

use windows::Media::Control::{
    GlobalSystemMediaTransportControlsSessionManager,
    GlobalSystemMediaTransportControlsSessionPlaybackStatus,
};

use crate::protocol::{CmdErr, PcMediaState};

pub struct MediaController;

impl MediaController {
    pub fn new() -> Self {
        Self
    }

    pub fn snapshot(&self) -> Option<PcMediaState> {
        let mgr = GlobalSystemMediaTransportControlsSessionManager::RequestAsync()
            .ok()?
            .get()
            .ok()?;
        let session = mgr.GetCurrentSession().ok()?;
        let props = session.TryGetMediaPropertiesAsync().ok()?.get().ok()?;
        let playback = session.GetPlaybackInfo().ok()?;
        let timeline = session.GetTimelineProperties().ok()?;
        let controls = playback.Controls().ok()?;

        let app_id = session.SourceAppUserModelId().ok()?.to_string();
        let title = props.Title().ok()?.to_string();
        let artist = props.Artist().ok()?.to_string();
        let album = props.AlbumTitle().ok()?.to_string();
        let playing = playback.PlaybackStatus().ok()
            == Some(GlobalSystemMediaTransportControlsSessionPlaybackStatus::Playing);
        let rate = playback
            .PlaybackRate()
            .ok()
            .and_then(|r| r.Value().ok())
            .unwrap_or(1.0);

        // WinRT TimeSpan Duration is in 100-nanosecond ticks -> convert to ms.
        let position = timeline
            .Position()
            .ok()
            .map(|d| d.Duration / 10_000)
            .unwrap_or(0);
        let length = timeline
            .EndTime()
            .ok()
            .map(|d| d.Duration / 10_000)
            .unwrap_or(0);

        Some(PcMediaState {
            id: app_id.clone(),
            app: app_id,
            title,
            artist,
            album,
            playing,
            position,
            length,
            rate,
            can_play: controls.IsPlayEnabled().unwrap_or(false),
            can_pause: controls.IsPauseEnabled().unwrap_or(false),
            can_next: controls.IsNextEnabled().unwrap_or(false),
            can_previous: controls.IsPreviousEnabled().unwrap_or(false),
            can_seek: controls.IsPlaybackPositionEnabled().unwrap_or(false),
            url: String::new(),
        })
    }

    pub fn command(&self, op: &str, value: Option<i64>) -> Result<(), CmdErr> {
        let mgr = GlobalSystemMediaTransportControlsSessionManager::RequestAsync()
            .map_err(|_| CmdErr::Unsupported)?
            .get()
            .map_err(|_| CmdErr::Unsupported)?;
        let session = mgr.GetCurrentSession().map_err(|_| CmdErr::NotFound)?;

        let ok = match op {
            "play" => session
                .TryPlayAsync()
                .and_then(|a| a.get())
                .unwrap_or(false),
            "pause" => session
                .TryPauseAsync()
                .and_then(|a| a.get())
                .unwrap_or(false),
            "toggle" => session
                .TryTogglePlayPauseAsync()
                .and_then(|a| a.get())
                .unwrap_or(false),
            "next" => session
                .TrySkipNextAsync()
                .and_then(|a| a.get())
                .unwrap_or(false),
            "previous" => session
                .TrySkipPreviousAsync()
                .and_then(|a| a.get())
                .unwrap_or(false),
            "seek" => {
                let ms = value.ok_or(CmdErr::BadArg)?;
                session
                    .TryChangePlaybackPositionAsync(ms * 10_000)
                    .and_then(|a| a.get())
                    .unwrap_or(false)
            }
            _ => return Err(CmdErr::Unsupported),
        };
        if ok {
            Ok(())
        } else {
            Err(CmdErr::Unsupported)
        }
    }
}
