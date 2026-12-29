//! Phase 3: Windows 11 Screen Mirror helpers (monitor metrics & absolute touch injection).

use std::sync::atomic::{AtomicBool, Ordering};

use windows::Win32::UI::Input::KeyboardAndMouse::{
    SendInput, INPUT, INPUT_0, INPUT_MOUSE, MOUSEEVENTF_ABSOLUTE, MOUSEEVENTF_LEFTDOWN,
    MOUSEEVENTF_LEFTUP, MOUSEEVENTF_MOVE, MOUSEINPUT,
};
use windows::Win32::UI::WindowsAndMessaging::{GetSystemMetrics, SM_CXSCREEN, SM_CYSCREEN};

use crate::screen::MonitorInfo;

pub struct ScreenController {
    pressed: AtomicBool,
}

impl ScreenController {
    pub fn new() -> Self {
        Self {
            pressed: AtomicBool::new(false),
        }
    }

    pub fn monitors(&self) -> Vec<MonitorInfo> {
        let w = unsafe { GetSystemMetrics(SM_CXSCREEN) }.max(1) as u32;
        let h = unsafe { GetSystemMetrics(SM_CYSCREEN) }.max(1) as u32;
        vec![MonitorInfo {
            name: "DISPLAY1".into(),
            w,
            h,
            focused: true,
        }]
    }

    pub fn touch(&self, x_norm: f32, y_norm: f32, down: bool) {
        let was_down = self.pressed.swap(down, Ordering::Relaxed);
        let mut flags = MOUSEEVENTF_ABSOLUTE | MOUSEEVENTF_MOVE;
        if down && !was_down {
            flags |= MOUSEEVENTF_LEFTDOWN;
        } else if !down && was_down {
            flags |= MOUSEEVENTF_LEFTUP;
        }
        let mi = MOUSEINPUT {
            dx: (x_norm.clamp(0.0, 1.0) * 65535.0).round() as i32,
            dy: (y_norm.clamp(0.0, 1.0) * 65535.0).round() as i32,
            dwFlags: flags,
            ..Default::default()
        };
        let input = INPUT {
            r#type: INPUT_MOUSE,
            Anonymous: INPUT_0 { mi },
        };
        unsafe {
            SendInput(&[input], std::mem::size_of::<INPUT>() as i32);
        }
    }
}
