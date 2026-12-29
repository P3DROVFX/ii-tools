//! Phase 1: Lock screen, session lock state, power actions, brightness, and Wake-on-LAN MACs.
//!
//! Planned Win32 APIs:
//! - `LockWorkStation()`
//! - `WTSRegisterSessionNotification` (`WM_WTSSESSION_CHANGE`: `WTS_SESSION_LOCK` / `WTS_SESSION_UNLOCK`)
//! - `ExitWindowsEx` / `InitiateSystemShutdownExW` for `power`

use std::sync::atomic::{AtomicBool, Ordering};

use windows::Win32::System::Shutdown::LockWorkStation;

use crate::protocol::CmdErr;

pub struct SystemController {
    locked: AtomicBool,
}

impl SystemController {
    pub fn new() -> Self {
        Self {
            locked: AtomicBool::new(false),
        }
    }

    pub fn is_locked(&self) -> bool {
        self.locked.load(Ordering::Relaxed)
    }

    pub fn lock_screen(&self) -> Result<(), CmdErr> {
        if self.is_locked() {
            return Err(CmdErr::Locked);
        }
        unsafe { LockWorkStation() }.map_err(|_| CmdErr::Unsupported)?;
        self.locked.store(true, Ordering::Relaxed);
        Ok(())
    }

    pub fn power_off(&self) -> Result<(), CmdErr> {
        Err(CmdErr::Unsupported)
    }

    pub fn reboot(&self) -> Result<(), CmdErr> {
        Err(CmdErr::Unsupported)
    }
}
