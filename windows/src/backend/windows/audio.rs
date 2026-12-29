//! Phase 1: WASAPI / Core Audio integration.
//!
//! Uses `IMMDeviceEnumerator` + `IAudioEndpointVolume` to read and control Windows 11
//! output/input endpoints, mapping Windows GUID strings to stable `i32` IDs for `iilink/1`.

use std::collections::HashMap;
use std::sync::Mutex;

use windows::core::PWSTR;
use windows::Win32::Devices::FunctionDiscovery::PKEY_Device_FriendlyName;
use windows::Win32::Media::Audio::Endpoints::IAudioEndpointVolume;
use windows::Win32::Media::Audio::{
    eCapture, eConsole, eRender, EDataFlow, IMMDevice, IMMDeviceEnumerator, MMDeviceEnumerator,
    DEVICE_STATE_ACTIVE,
};
use windows::Win32::System::Com::{
    CoCreateInstance, CoInitializeEx, CoTaskMemFree, CLSCTX_ALL, COINIT_MULTITHREADED, STGM_READ,
};

use crate::protocol::{AudioNode, AudioState, CmdErr};

struct IdMap {
    next: i32,
    str_to_id: HashMap<String, i32>,
    id_to_str: HashMap<i32, String>,
}

impl IdMap {
    fn new() -> Self {
        Self {
            next: 1,
            str_to_id: HashMap::new(),
            id_to_str: HashMap::new(),
        }
    }

    fn id_for(&mut self, guid: &str) -> i32 {
        if let Some(&id) = self.str_to_id.get(guid) {
            return id;
        }
        let id = self.next;
        self.next += 1;
        self.str_to_id.insert(guid.to_string(), id);
        self.id_to_str.insert(id, guid.to_string());
        id
    }

    fn guid_for(&self, id: i32) -> Option<String> {
        self.id_to_str.get(&id).cloned()
    }
}

pub struct AudioController {
    ids: Mutex<IdMap>,
}

impl AudioController {
    pub fn new() -> Self {
        Self {
            ids: Mutex::new(IdMap::new()),
        }
    }

    pub fn snapshot(&self) -> Option<AudioState> {
        unsafe {
            let _ = CoInitializeEx(None, COINIT_MULTITHREADED);
            let enumerator: IMMDeviceEnumerator =
                CoCreateInstance(&MMDeviceEnumerator, None, CLSCTX_ALL).ok()?;

            let default_out_guid = enumerator
                .GetDefaultAudioEndpoint(eRender, eConsole)
                .ok()
                .and_then(|d| device_guid(&d));
            let default_in_guid = enumerator
                .GetDefaultAudioEndpoint(eCapture, eConsole)
                .ok()
                .and_then(|d| device_guid(&d));

            let outputs = self.list_endpoints(&enumerator, eRender);
            let inputs = self.list_endpoints(&enumerator, eCapture);

            let mut map = self.ids.lock().unwrap();
            let out_id = default_out_guid
                .as_deref()
                .map(|g| map.id_for(g))
                .unwrap_or(-1);
            let in_id = default_in_guid
                .as_deref()
                .map(|g| map.id_for(g))
                .unwrap_or(-1);

            Some(AudioState {
                out: out_id,
                input: in_id,
                outputs,
                inputs,
                // Per-app sessions via IAudioSessionManager2 will be populated next.
                apps: Vec::new(),
            })
        }
    }

    pub fn set_volume(&self, id: i32, vol: f32) -> Result<(), CmdErr> {
        let guid = self
            .ids
            .lock()
            .unwrap()
            .guid_for(id)
            .ok_or(CmdErr::NotFound)?;
        unsafe {
            let _ = CoInitializeEx(None, COINIT_MULTITHREADED);
            let enumerator: IMMDeviceEnumerator =
                CoCreateInstance(&MMDeviceEnumerator, None, CLSCTX_ALL)
                    .map_err(|_| CmdErr::Unsupported)?;
            let wide: Vec<u16> = guid.encode_utf16().chain(Some(0)).collect();
            let dev = enumerator
                .GetDevice(windows::core::PCWSTR(wide.as_ptr()))
                .map_err(|_| CmdErr::NotFound)?;
            let ep_vol: IAudioEndpointVolume = dev
                .Activate(CLSCTX_ALL, None)
                .map_err(|_| CmdErr::Unsupported)?;
            ep_vol
                .SetMasterVolumeLevelScalar(vol.clamp(0.0, 1.0), std::ptr::null())
                .map_err(|_| CmdErr::Unsupported)?;
        }
        Ok(())
    }

    pub fn set_mute(&self, id: i32, mute: bool) -> Result<(), CmdErr> {
        let guid = self
            .ids
            .lock()
            .unwrap()
            .guid_for(id)
            .ok_or(CmdErr::NotFound)?;
        unsafe {
            let _ = CoInitializeEx(None, COINIT_MULTITHREADED);
            let enumerator: IMMDeviceEnumerator =
                CoCreateInstance(&MMDeviceEnumerator, None, CLSCTX_ALL)
                    .map_err(|_| CmdErr::Unsupported)?;
            let wide: Vec<u16> = guid.encode_utf16().chain(Some(0)).collect();
            let dev = enumerator
                .GetDevice(windows::core::PCWSTR(wide.as_ptr()))
                .map_err(|_| CmdErr::NotFound)?;
            let ep_vol: IAudioEndpointVolume = dev
                .Activate(CLSCTX_ALL, None)
                .map_err(|_| CmdErr::Unsupported)?;
            ep_vol
                .SetMute(mute, std::ptr::null())
                .map_err(|_| CmdErr::Unsupported)?;
        }
        Ok(())
    }

    pub fn set_default_device(&self, _id: i32) -> Result<(), CmdErr> {
        // Switching Windows default audio endpoint requires the undocumented COM
        // IPolicyConfig interface; planned as a follow-up helper.
        Err(CmdErr::Unsupported)
    }

    unsafe fn list_endpoints(
        &self,
        enumerator: &IMMDeviceEnumerator,
        flow: EDataFlow,
    ) -> Vec<AudioNode> {
        let Ok(col) = enumerator.EnumAudioEndpoints(flow, DEVICE_STATE_ACTIVE) else {
            return Vec::new();
        };
        let count = col.GetCount().unwrap_or(0);
        let mut nodes = Vec::with_capacity(count as usize);
        let mut map = self.ids.lock().unwrap();
        for i in 0..count {
            let Ok(dev) = col.Item(i) else { continue };
            let Some(guid) = device_guid(&dev) else { continue };
            let name = device_name(&dev).unwrap_or_else(|| guid.clone());
            let (vol, mute) = match dev.Activate::<IAudioEndpointVolume>(CLSCTX_ALL, None) {
                Ok(v) => (
                    v.GetMasterVolumeLevelScalar().unwrap_or(0.0),
                    v.GetMute().map(|b| b.as_bool()).unwrap_or(false),
                ),
                Err(_) => (0.0, false),
            };
            nodes.push(AudioNode {
                id: map.id_for(&guid),
                name,
                vol,
                mute,
            });
        }
        nodes
    }
}

unsafe fn device_guid(dev: &IMMDevice) -> Option<String> {
    let pwstr: PWSTR = dev.GetId().ok()?;
    let s = pwstr.to_string().ok();
    CoTaskMemFree(Some(pwstr.0 as *const _));
    s
}

unsafe fn device_name(dev: &IMMDevice) -> Option<String> {
    let store = dev.OpenPropertyStore(STGM_READ).ok()?;
    let prop = store.GetValue(&PKEY_Device_FriendlyName).ok()?;
    let s = prop.to_string();
    if s.is_empty() { None } else { Some(s) }
}
