//! Phase 2: Touchpad, Keyboard & Presenter via Win32 `SendInput`.

use windows::Win32::UI::Input::KeyboardAndMouse::{
    SendInput, VkKeyScanW, INPUT, INPUT_0, INPUT_KEYBOARD, INPUT_MOUSE, KEYBDINPUT,
    KEYBD_EVENT_FLAGS, KEYEVENTF_EXTENDEDKEY, KEYEVENTF_KEYUP, KEYEVENTF_UNICODE,
    MOUSEEVENTF_HWHEEL, MOUSEEVENTF_LEFTDOWN, MOUSEEVENTF_LEFTUP, MOUSEEVENTF_MIDDLEDOWN,
    MOUSEEVENTF_MIDDLEUP, MOUSEEVENTF_MOVE, MOUSEEVENTF_RIGHTDOWN, MOUSEEVENTF_RIGHTUP,
    MOUSEEVENTF_WHEEL, MOUSEINPUT, VIRTUAL_KEY, VK_BACK, VK_CONTROL, VK_DELETE, VK_DOWN, VK_END,
    VK_ESCAPE, VK_F1, VK_F10, VK_F11, VK_F12, VK_F2, VK_F3, VK_F4, VK_F5, VK_F6, VK_F7, VK_F8,
    VK_F9, VK_HOME, VK_INSERT, VK_LEFT, VK_LWIN, VK_MENU, VK_NEXT, VK_PRIOR, VK_RETURN, VK_RIGHT,
    VK_SHIFT, VK_SPACE, VK_TAB, VK_UP,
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
        let mut mods: Vec<VIRTUAL_KEY> = mods.iter().filter_map(|m| map_modifier(m)).collect();
        let vk = match (map_virtual_key(key), symbol(key)) {
            (Some(vk), _) => vk,
            // The phone's keyboard has US keycaps, whatever layout this PC uses.
            (None, Some(c)) if mods.iter().all(|&m| m == VK_SHIFT) => {
                let c = if mods.is_empty() { c } else { shifted(c) };
                return self.type_text(c.encode_utf8(&mut [0; 4]));
            }
            (None, Some(c)) => {
                // A shortcut needs the key that has this character in the PC's layout.
                let scan = unsafe { VkKeyScanW(c as u16) };
                if scan == -1 {
                    return;
                }
                if scan & 0x100 != 0 && !mods.contains(&VK_SHIFT) {
                    mods.push(VK_SHIFT);
                }
                VIRTUAL_KEY(scan as u16 & 0xff)
            }
            (None, None) => return,
        };
        let mut inputs = Vec::with_capacity(mods.len() * 2 + 2);
        for &m in &mods {
            inputs.push(key_input(m, false));
        }
        inputs.push(key_input(vk, false));
        inputs.push(key_input(vk, true));
        for &m in mods.iter().rev() {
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

/// Keys that share a code with the numeric pad. Without the extended flag Windows takes
/// them for the pad's, and with Num Lock on Shift+arrow stops selecting text.
fn extended(vk: VIRTUAL_KEY) -> bool {
    matches!(
        vk,
        VK_LEFT
            | VK_RIGHT
            | VK_UP
            | VK_DOWN
            | VK_HOME
            | VK_END
            | VK_PRIOR
            | VK_NEXT
            | VK_INSERT
            | VK_DELETE
            | VK_LWIN
    )
}

fn key_input(vk: VIRTUAL_KEY, up: bool) -> INPUT {
    let mut flags = KEYBD_EVENT_FLAGS::default();
    if extended(vk) {
        flags |= KEYEVENTF_EXTENDEDKEY;
    }
    if up {
        flags |= KEYEVENTF_KEYUP;
    }
    INPUT {
        r#type: INPUT_KEYBOARD,
        Anonymous: INPUT_0 {
            ki: KEYBDINPUT {
                wVk: vk,
                dwFlags: flags,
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

/// A key named by the punctuation on it.
fn symbol(key: &str) -> Option<char> {
    let mut chars = key.chars();
    let c = chars.next().filter(char::is_ascii_punctuation)?;
    chars.next().is_none().then_some(c)
}

/// What Shift makes of a punctuation key with US keycaps.
fn shifted(c: char) -> char {
    match c {
        '-' => '_',
        '=' => '+',
        '[' => '{',
        ']' => '}',
        '\\' => '|',
        ';' => ':',
        '\'' => '"',
        '`' => '~',
        ',' => '<',
        '.' => '>',
        '/' => '?',
        other => other,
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
        "Prior" | "PageUp" | "Page_Up" => Some(VK_PRIOR),
        "Next" | "PageDown" | "Page_Down" => Some(VK_NEXT),
        "Insert" => Some(VK_INSERT),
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

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn every_key_of_the_phone_keyboard_does_something() {
        // PcKeyboardPanel.kt
        let named = [
            "Escape",
            "BackSpace",
            "Tab",
            "Return",
            "space",
            "Left",
            "Right",
            "Up",
            "Down",
            "Home",
            "End",
            "Page_Up",
            "Page_Down",
            "Insert",
            "Delete",
            "F1",
            "F12",
            "a",
            "0",
        ];
        for key in named {
            assert!(map_virtual_key(key).is_some(), "{key}");
        }
        for key in ["-", "=", "[", "]", "\\", ";", "'", "`", ",", ".", "/"] {
            let c = symbol(key).unwrap();
            assert!(map_virtual_key(key).is_none());
            assert_ne!(shifted(c), c, "{key}");
        }
        assert!(symbol("Page_Up").is_none());
    }

    #[test]
    fn navigation_keys_are_not_the_numeric_pad() {
        let flags = |key, up| unsafe {
            let input = key_input(map_virtual_key(key).unwrap(), up);
            input.Anonymous.ki.dwFlags
        };
        assert_eq!(flags("Left", false), KEYEVENTF_EXTENDEDKEY);
        assert_eq!(
            flags("Delete", true),
            KEYEVENTF_EXTENDEDKEY | KEYEVENTF_KEYUP
        );
        assert_eq!(flags("a", false), KEYBD_EVENT_FLAGS::default());
    }
}
