//! Phase 3: Windows 11 Screen Mirror helpers (monitor metrics & absolute touch injection).

use windows::Win32::UI::Input::KeyboardAndMouse::{
    SendInput, INPUT, INPUT_0, INPUT_MOUSE, MOUSEEVENTF_ABSOLUTE, MOUSEEVENTF_LEFTDOWN,
    MOUSEEVENTF_MOVE, MOUSEINPUT,
};
use windows::Win32::UI::WindowsAndMessaging::{GetSystemMetrics, SM_CXSCREEN, SM_CYSCREEN};

use crate::screen::MonitorInfo;

pub struct ScreenController;

impl ScreenController {
    pub fn new() -> Self {
        Self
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
        let mut flags = MOUSEEVENTF_ABSOLUTE | MOUSEEVENTF_MOVE;
        if down {
            flags |= MOUSEEVENTF_LEFTDOWN;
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

// One top-down DIB is reused on the capture thread. Only the primary display is
// advertised so its coordinates also match SendInput's absolute desktop space.
use crate::screen::FrameSource;
use std::ffi::c_void;
use windows::Win32::Graphics::Gdi::{
    BitBlt, CreateCompatibleDC, CreateDIBSection, DeleteDC, DeleteObject, GdiFlush, GetDC,
    ReleaseDC, SelectObject, SetBrushOrgEx, SetStretchBltMode, StretchBlt, BITMAPINFO,
    BITMAPINFOHEADER, BI_RGB, DIB_RGB_COLORS, HALFTONE, HBITMAP, HDC, HGDIOBJ, SRCCOPY,
};
use windows::Win32::UI::WindowsAndMessaging::{
    DrawIconEx, GetCursorInfo, GetIconInfo, CURSORINFO, CURSOR_SHOWING, DI_NORMAL, HICON, ICONINFO,
    SM_CXCURSOR, SM_CYCURSOR,
};

#[derive(Default)]
pub struct Desktop {
    screen: HDC,
    buffer: HDC,
    bitmap: HBITMAP,
    previous: HGDIOBJ,
    bits: *mut c_void,
    width: i32,
    height: i32,
}

impl Desktop {
    pub fn new(width: usize, height: usize) -> Result<Self, String> {
        unsafe {
            let mut d = Self {
                screen: GetDC(None),
                width: width as i32,
                height: height as i32,
                ..Default::default()
            };
            if d.screen.is_invalid() {
                return Err("GetDC".into());
            }
            d.buffer = CreateCompatibleDC(d.screen);
            if d.buffer.is_invalid() {
                return Err("CreateCompatibleDC".into());
            }
            let info = BITMAPINFO {
                bmiHeader: BITMAPINFOHEADER {
                    biSize: std::mem::size_of::<BITMAPINFOHEADER>() as u32,
                    biWidth: d.width,
                    biHeight: -d.height,
                    biPlanes: 1,
                    biBitCount: 32,
                    biCompression: BI_RGB.0,
                    ..Default::default()
                },
                ..Default::default()
            };
            d.bitmap = CreateDIBSection(d.screen, &info, DIB_RGB_COLORS, &mut d.bits, None, 0)
                .map_err(|err| err.to_string())?;
            d.previous = SelectObject(d.buffer, d.bitmap);
            if d.previous.is_invalid() || d.bits.is_null() {
                return Err("SelectObject".into());
            }
            SetStretchBltMode(d.buffer, HALFTONE);
            let _ = SetBrushOrgEx(d.buffer, 0, 0, None);
            Ok(d)
        }
    }

    unsafe fn draw_cursor(&self, w: i32, h: i32) {
        let mut cursor = CURSORINFO {
            cbSize: std::mem::size_of::<CURSORINFO>() as u32,
            ..Default::default()
        };
        if GetCursorInfo(&mut cursor).is_err() || cursor.flags != CURSOR_SHOWING {
            return;
        }
        let icon = HICON(cursor.hCursor.0);
        let mut info = ICONINFO::default();
        if GetIconInfo(icon, &mut info).is_err() {
            return;
        }
        let _ = DrawIconEx(
            self.buffer,
            (cursor.ptScreenPos.x - info.xHotspot as i32) * self.width / w,
            (cursor.ptScreenPos.y - info.yHotspot as i32) * self.height / h,
            icon,
            GetSystemMetrics(SM_CXCURSOR) * self.width / w,
            GetSystemMetrics(SM_CYCURSOR) * self.height / h,
            0,
            None,
            DI_NORMAL,
        );
        // GetIconInfo returns owned bitmaps even for a shared system cursor.
        let _ = DeleteObject(info.hbmMask);
        if !info.hbmColor.is_invalid() {
            let _ = DeleteObject(info.hbmColor);
        }
    }
}

impl FrameSource for Desktop {
    fn capture(&mut self) -> Result<&[u8], String> {
        // No CAPTUREBLT: it makes the real mouse pointer flicker, and with the desktop
        // compositor SRCCOPY already includes layered windows.
        unsafe {
            let w = GetSystemMetrics(SM_CXSCREEN);
            let h = GetSystemMetrics(SM_CYSCREEN);
            if w <= 0 || h <= 0 {
                return Err("No display".into());
            }
            if (w, h) == (self.width, self.height) {
                BitBlt(
                    self.buffer,
                    0,
                    0,
                    w,
                    h,
                    self.screen,
                    0,
                    0,
                    SRCCOPY,
                )
                .map_err(|err| err.to_string())?;
            } else if !StretchBlt(
                self.buffer,
                0,
                0,
                self.width,
                self.height,
                self.screen,
                0,
                0,
                w,
                h,
                SRCCOPY,
            )
            .as_bool()
            {
                return Err("StretchBlt".into());
            }
            self.draw_cursor(w, h);
            if !GdiFlush().as_bool() {
                return Err("GdiFlush".into());
            }
            // 32 bpp has no row padding. The borrow prevents another blit or
            // deletion until the encoder has consumed this frame.
            Ok(std::slice::from_raw_parts(
                self.bits.cast(),
                (self.width * self.height * 4) as usize,
            ))
        }
    }
}

impl Drop for Desktop {
    fn drop(&mut self) {
        unsafe {
            if !self.previous.is_invalid() {
                SelectObject(self.buffer, self.previous);
            }
            if !self.bitmap.is_invalid() {
                let _ = DeleteObject(self.bitmap);
            }
            if !self.buffer.is_invalid() {
                let _ = DeleteDC(self.buffer);
            }
            if !self.screen.is_invalid() {
                ReleaseDC(None, self.screen);
            }
        }
    }
}
