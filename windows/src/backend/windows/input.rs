//! Phase 2: Touchpad, Keyboard & Presenter via Win32 `SendInput`.

use windows::Win32::UI::Input::KeyboardAndMouse::{
    SendInput, INPUT, INPUT_0, INPUT_KEYBOARD, INPUT_MOUSE, KEYBDINPUT, KEYEVENTF_KEYUP,
    KEYEVENTF_UNICODE, MOUSEEVENTF_HWHEEL, MOUSEEVENTF_LEFTDOWN, MOUSEEVENTF_LEFTUP,
    MOUSEEVENTF_MIDDLEDOWN, MOUSEEVENTF_MIDDLEUP, MOUSEEVENTF_MOVE, MOUSEEVENTF_RIGHTDOWN,
    MOUSEEVENTF_RIGHTUP, MOUSEEVENTF_WHEEL, MOUSEINPUT, VIRTUAL_KEY, VK_BACK, VK_CONTROL,
    VK_DELETE, VK_DOWN, VK_END, VK_ESCAPE, VK_F1, VK_F10, VK_F11, VK_F12, VK_F2, VK_F3, VK_F4,
    VK_F5, VK_F6, VK_F7, VK_F8, VK_F9, VK_HOME, VK_LEFT, VK_LWIN, VK_MENU, VK_NEXT, VK_PRIOR,
    VK_RETURN, VK_RIGHT, VK_SHIFT, VK_SPACE, VK_TAB, VK_UP,
};

pub struct InputController;

impl InputController {
    pub fn new() -> Self {
        Self
    }

    pub fn mouse_move(&self, dx: f32, dy: f32) {
        let ix = dx.round() as i32;
        let iy = dy.round() as i32;
        if ix == 0 && iy == 0 {
            return;
        }
        send_mouse(MOUSEINPUT {
            dx: ix,
            dy: iy,
            dwFlags: MOUSEEVENTF_MOVE,
            ..Default::default()
        });
    }

    pub fn mouse_scroll(&self, dx: f32, dy: f32) {
        let iy = dy.round() as i32;
        if iy != 0 {
            send_mouse(MOUSEINPUT {
                mouseData: iy as u32,
                dwFlags: MOUSEEVENTF_WHEEL,
                ..Default::default()
            });
        }
        let ix = dx.round() as i32;
        if ix != 0 {
            send_mouse(MOUSEINPUT {
                mouseData: ix as u32,
                dwFlags: MOUSEEVENTF_HWHEEL,
                ..Default::default()
            });
        }
    }

    pub fn mouse_button(&self, btn: &str, down: bool) {
        let flags = match (btn, down) {
            ("left", true) => MOUSEEVENTF_LEFTDOWN,
            ("left", false) => MOUSEEVENTF_LEFTUP,
            ("right", true) => MOUSEEVENTF_RIGHTDOWN,
            ("right", false) => MOUSEEVENTF_RIGHTUP,
            ("middle", true) => MOUSEEVENTF_MIDDLEDOWN,
            ("middle", false) => MOUSEEVENTF_MIDDLEUP,
            _ => return,
        };
        send_mouse(MOUSEINPUT {
            dwFlags: flags,
            ..Default::default()
        });
    }

    pub fn type_text(&self, text: &str) {
        let mut inputs = Vec::with_capacity(text.len() * 2);
        for unit in text.encode_utf16() {
            inputs.push(INPUT {
                r#type: INPUT_KEYBOARD,
                Anonymous: INPUT_0 {
                    ki: KEYBDINPUT {
                        wScan: unit,
                        dwFlags: KEYEVENTF_UNICODE,
                        ..Default::default()
                    },
                },
            });
            inputs.push(INPUT {
                r#type: INPUT_KEYBOARD,
                Anonymous: INPUT_0 {
                    ki: KEYBDINPUT {
                        wScan: unit,
                        dwFlags: KEYEVENTF_UNICODE | KEYEVENTF_KEYUP,
                        ..Default::default()
                    },
                },
            });
        }
        if !inputs.is_empty() {
            unsafe {
                SendInput(&inputs, std::mem::size_of::<INPUT>() as i32);
            }
        }
    }

    pub fn press_key(&self, key: &str, mods: &[String]) {
        let Some(vk) = map_virtual_key(key) else {
            return;
        };
        let mod_vks: Vec<VIRTUAL_KEY> = mods.iter().filter_map(|m| map_modifier(m)).collect();
        let mut inputs = Vec::with_capacity(mod_vks.len() * 2 + 2);
        for &m in &mod_vks {
            inputs.push(key_input(m, false));
        }
        inputs.push(key_input(vk, false));
        inputs.push(key_input(vk, true));
        for &m in mod_vks.iter().rev() {
            inputs.push(key_input(m, true));
        }
        unsafe {
            SendInput(&inputs, std::mem::size_of::<INPUT>() as i32);
        }
    }
}

fn send_mouse(mi: MOUSEINPUT) {
    let input = INPUT {
        r#type: INPUT_MOUSE,
        Anonymous: INPUT_0 { mi },
    };
    unsafe {
        SendInput(&[input], std::mem::size_of::<INPUT>() as i32);
    }
}

fn key_input(vk: VIRTUAL_KEY, up: bool) -> INPUT {
    INPUT {
        r#type: INPUT_KEYBOARD,
        Anonymous: INPUT_0 {
            ki: KEYBDINPUT {
                wVk: vk,
                dwFlags: if up {
                    KEYEVENTF_KEYUP
                } else {
                    Default::default()
                },
                ..Default::default()
            },
        },
    }
}

fn map_modifier(m: &str) -> Option<VIRTUAL_KEY> {
    match m.to_lowercase().as_str() {
        "ctrl" | "control" => Some(VK_CONTROL),
        "alt" => Some(VK_MENU),
        "shift" => Some(VK_SHIFT),
        "super" | "meta" | "win" => Some(VK_LWIN),
        _ => None,
    }
}

fn map_virtual_key(key: &str) -> Option<VIRTUAL_KEY> {
    match key {
        "Return" | "Enter" => Some(VK_RETURN),
        "BackSpace" | "Backspace" => Some(VK_BACK),
        "Escape" | "Esc" => Some(VK_ESCAPE),
        "Tab" => Some(VK_TAB),
        "space" | "Space" | " " => Some(VK_SPACE),
        "Left" => Some(VK_LEFT),
        "Right" => Some(VK_RIGHT),
        "Up" => Some(VK_UP),
        "Down" => Some(VK_DOWN),
        "Home" => Some(VK_HOME),
        "End" => Some(VK_END),
        "Prior" | "PageUp" => Some(VK_PRIOR),
        "Next" | "PageDown" => Some(VK_NEXT),
        "Delete" => Some(VK_DELETE),
        "F1" => Some(VK_F1),
        "F2" => Some(VK_F2),
        "F3" => Some(VK_F3),
        "F4" => Some(VK_F4),
        "F5" => Some(VK_F5),
        "F6" => Some(VK_F6),
        "F7" => Some(VK_F7),
        "F8" => Some(VK_F8),
        "F9" => Some(VK_F9),
        "F10" => Some(VK_F10),
        "F11" => Some(VK_F11),
        "F12" => Some(VK_F12),
        s if s.len() == 1 => {
            let ch = s.chars().next()?.to_ascii_uppercase();
            if ch.is_ascii_alphanumeric() {
                Some(VIRTUAL_KEY(ch as u16))
            } else {
                None
            }
        }
        _ => None,
    }
}
