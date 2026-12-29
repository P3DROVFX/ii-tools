//! Phase 3: Screen Mirror (`screen`, `screenMirror`, `screenWifi`, `screenUdp`, `screenAudio`).
//!
//! Planned Windows 11 pipeline:
//! - Capture: `Windows.Graphics.Capture` (WGC) or DXGI Desktop Duplication (`IDXGIOutputDuplication`)
//! - Encode: Hardware H.264/HEVC via Media Foundation (NVENC / AMF / QuickSync) or `ffmpeg`
//! - Audio: WASAPI Loopback (`AUDCLNT_STREAMFLAGS_LOOPBACK`) -> Opus 48 kHz stereo
//! - Touch/Input: `SendInput` / `InjectTouchInput`
//! - Transport: Reuses `iilink/1` `/iilink/1/screen` WebSocket + UDP AES-256-GCM + Reed-Solomon FEC
