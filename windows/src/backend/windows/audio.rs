//! Phase 1: WASAPI / Core Audio integration (devices + per-app sessions + change watcher).

use std::collections::HashMap;
use std::path::Path;
use std::sync::{Arc, Mutex};
use std::time::Duration;

use tokio::sync::broadcast;
use windows::core::{Interface, PWSTR};
use windows::Win32::Devices::FunctionDiscovery::PKEY_Device_FriendlyName;
use windows::Win32::Foundation::CloseHandle;
use windows::Win32::Media::Audio::Endpoints::IAudioEndpointVolume;
use windows::Win32::Media::Audio::{
    eCapture, eConsole, eRender, EDataFlow, IAudioSessionControl2, IAudioSessionManager2,
    IMMDevice, IMMDeviceEnumerator, ISimpleAudioVolume, MMDeviceEnumerator, DEVICE_STATE_ACTIVE,
};
use windows::Win32::System::Com::{
    CoCreateInstance, CoInitializeEx, CoTaskMemFree, CLSCTX_ALL, COINIT_MULTITHREADED, STGM_READ,
};
use windows::Win32::System::Threading::{
    OpenProcess, QueryFullProcessImageNameW, PROCESS_NAME_WIN32, PROCESS_QUERY_LIMITED_INFORMATION,
};

use crate::protocol::{AudioNode, AudioState, CmdErr, HostEvent};

#[derive(Debug, Clone, PartialEq, Eq, Hash)]
enum NodeTarget {
    Endpoint(String),
    AppSession(u32),
}

struct IdMap {
    next: i32,
    target_to_id: HashMap<NodeTarget, i32>,
    id_to_target: HashMap<i32, NodeTarget>,
}

impl IdMap {
    fn new() -> Self {
        Self {
            next: 1,
            target_to_id: HashMap::new(),
            id_to_target: HashMap::new(),
        }
    }

    fn id_for(&mut self, target: NodeTarget) -> i32 {
        if let Some(&id) = self.target_to_id.get(&target) {
            return id;
        }
        let id = self.next;
        self.next += 1;
        self.target_to_id.insert(target.clone(), id);
        self.id_to_target.insert(id, target);
        id
    }

    fn target_for(&self, id: i32) -> Option<NodeTarget> {
        self.id_to_target.get(&id).cloned()
    }
}

pub struct AudioController {
    ids: Arc<Mutex<IdMap>>,
}

impl AudioController {
    pub fn new() -> Self {
        Self {
            ids: Arc::new(Mutex::new(IdMap::new())),
        }
    }

    /// Watches WASAPI state changes and pushes `HostEvent::AudioChanged` only when values change.
    pub fn start_watcher(&self, tx: broadcast::Sender<HostEvent>) {
        let ids = self.ids.clone();
        std::thread::spawn(move || {
            let ctrl = AudioController { ids };
            let mut last: Option<AudioState> = None;
            loop {
                std::thread::sleep(Duration::from_millis(750));
                if tx.receiver_count() == 0 {
                    continue;
                }
                let current = ctrl.snapshot();
                if current.is_some() && current != last {
                    last = current.clone();
                    if let Some(st) = current {
                        let _ = tx.send(HostEvent::AudioChanged(st));
                    }
                }
            }
        });
    }

    pub fn snapshot(&self) -> Option<AudioState> {
        unsafe {
            let _ = CoInitializeEx(None, COINIT_MULTITHREADED);
            let enumerator: IMMDeviceEnumerator =
                CoCreateInstance(&MMDeviceEnumerator, None, CLSCTX_ALL).ok()?;

            let default_out_dev = enumerator.GetDefaultAudioEndpoint(eRender, eConsole).ok();
            let default_out_guid = default_out_dev.as_ref().and_then(|d| device_guid(d));
            let default_in_guid = enumerator
                .GetDefaultAudioEndpoint(eCapture, eConsole)
                .ok()
                .and_then(|d| device_guid(&d));

            let outputs = self.list_endpoints(&enumerator, eRender);
            let inputs = self.list_endpoints(&enumerator, eCapture);
            let apps = default_out_dev
                .as_ref()
                .map(|d| self.list_app_sessions(d))
                .unwrap_or_default();

            let mut map = self.ids.lock().unwrap();
            let out_id = default_out_guid
                .map(|g| map.id_for(NodeTarget::Endpoint(g)))
                .unwrap_or(-1);
            let in_id = default_in_guid
                .map(|g| map.id_for(NodeTarget::Endpoint(g)))
                .unwrap_or(-1);

            Some(AudioState {
                out: out_id,
                input: in_id,
                outputs,
                inputs,
                apps,
            })
        }
    }

    pub fn set_volume(&self, id: i32, vol: f32) -> Result<(), CmdErr> {
        let target = self
            .ids
            .lock()
            .unwrap()
            .target_for(id)
            .ok_or(CmdErr::NotFound)?;
        let clamped = vol.clamp(0.0, 1.0);
        unsafe {
            let _ = CoInitializeEx(None, COINIT_MULTITHREADED);
            let enumerator: IMMDeviceEnumerator =
                CoCreateInstance(&MMDeviceEnumerator, None, CLSCTX_ALL)
                    .map_err(|_| CmdErr::Unsupported)?;
            match target {
                NodeTarget::Endpoint(guid) => {
                    let wide: Vec<u16> = guid.encode_utf16().chain(Some(0)).collect();
                    let dev = enumerator
                        .GetDevice(windows::core::PCWSTR(wide.as_ptr()))
                        .map_err(|_| CmdErr::NotFound)?;
                    let ep_vol: IAudioEndpointVolume = dev
                        .Activate(CLSCTX_ALL, None)
                        .map_err(|_| CmdErr::Unsupported)?;
                    ep_vol
                        .SetMasterVolumeLevelScalar(clamped, std::ptr::null())
                        .map_err(|_| CmdErr::Unsupported)?;
                }
                NodeTarget::AppSession(pid) => {
                    let dev = enumerator
                        .GetDefaultAudioEndpoint(eRender, eConsole)
                        .map_err(|_| CmdErr::NotFound)?;
                    with_app_session_volume(&dev, pid, |sv| {
                        sv.SetMasterVolume(clamped, std::ptr::null())
                            .map_err(|_| CmdErr::Unsupported)
                    })?;
                }
            }
        }
        Ok(())
    }

    pub fn set_mute(&self, id: i32, mute: bool) -> Result<(), CmdErr> {
        let target = self
            .ids
            .lock()
            .unwrap()
            .target_for(id)
            .ok_or(CmdErr::NotFound)?;
        unsafe {
            let _ = CoInitializeEx(None, COINIT_MULTITHREADED);
            let enumerator: IMMDeviceEnumerator =
                CoCreateInstance(&MMDeviceEnumerator, None, CLSCTX_ALL)
                    .map_err(|_| CmdErr::Unsupported)?;
            match target {
                NodeTarget::Endpoint(guid) => {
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
                NodeTarget::AppSession(pid) => {
                    let dev = enumerator
                        .GetDefaultAudioEndpoint(eRender, eConsole)
                        .map_err(|_| CmdErr::NotFound)?;
                    with_app_session_volume(&dev, pid, |sv| {
                        sv.SetMute(mute, std::ptr::null())
                            .map_err(|_| CmdErr::Unsupported)
                    })?;
                }
            }
        }
        Ok(())
    }

    pub fn set_default_device(&self, _id: i32) -> Result<(), CmdErr> {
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
                id: map.id_for(NodeTarget::Endpoint(guid)),
                name,
                vol,
                mute,
            });
        }
        nodes
    }

    unsafe fn list_app_sessions(&self, default_out: &IMMDevice) -> Vec<AudioNode> {
        let Ok(mgr) = default_out.Activate::<IAudioSessionManager2>(CLSCTX_ALL, None) else {
            return Vec::new();
        };
        let Ok(enumerator) = mgr.GetSessionEnumerator() else {
            return Vec::new();
        };
        let count = enumerator.GetCount().unwrap_or(0);
        let mut nodes = Vec::new();
        let mut seen_pids = std::collections::HashSet::new();
        let mut map = self.ids.lock().unwrap();
        for i in 0..count {
            let Ok(ctrl) = enumerator.GetSession(i) else {
                continue;
            };
            let Ok(ctrl2) = ctrl.cast::<IAudioSessionControl2>() else {
                continue;
            };
            if ctrl2.IsSystemSoundsSession().is_ok() {
                continue;
            }
            let Ok(pid) = ctrl2.GetProcessId() else {
                continue;
            };
            if pid == 0 || !seen_pids.insert(pid) {
                continue;
            }
            let Ok(sv) = ctrl.cast::<ISimpleAudioVolume>() else {
                continue;
            };
            let vol = sv.GetMasterVolume().unwrap_or(1.0);
            let mute = sv.GetMute().map(|b| b.as_bool()).unwrap_or(false);
            let name = process_friendly_name(pid).unwrap_or_else(|| format!("PID {pid}"));
            nodes.push(AudioNode {
                id: map.id_for(NodeTarget::AppSession(pid)),
                name,
                vol,
                mute,
            });
        }
        nodes
    }
}

unsafe fn with_app_session_volume<F>(
    default_out: &IMMDevice,
    target_pid: u32,
    f: F,
) -> Result<(), CmdErr>
where
    F: Fn(&ISimpleAudioVolume) -> Result<(), CmdErr>,
{
    let mgr: IAudioSessionManager2 = default_out
        .Activate(CLSCTX_ALL, None)
        .map_err(|_| CmdErr::Unsupported)?;
    let enumerator = mgr
        .GetSessionEnumerator()
        .map_err(|_| CmdErr::Unsupported)?;
    let count = enumerator.GetCount().unwrap_or(0);
    let mut found = false;
    for i in 0..count {
        let Ok(ctrl) = enumerator.GetSession(i) else {
            continue;
        };
        let Ok(ctrl2) = ctrl.cast::<IAudioSessionControl2>() else {
            continue;
        };
        if ctrl2.GetProcessId().ok() == Some(target_pid) {
            if let Ok(sv) = ctrl.cast::<ISimpleAudioVolume>() {
                f(&sv)?;
                found = true;
            }
        }
    }
    if found { Ok(()) } else { Err(CmdErr::NotFound) }
}

unsafe fn process_friendly_name(pid: u32) -> Option<String> {
    let handle = OpenProcess(PROCESS_QUERY_LIMITED_INFORMATION, false, pid).ok()?;
    let mut buf = vec![0u16; 512];
    let mut len = buf.len() as u32;
    let ok = QueryFullProcessImageNameW(handle, PROCESS_NAME_WIN32, PWSTR(buf.as_mut_ptr()), &mut len).is_ok();
    let _ = CloseHandle(handle);
    if !ok || len == 0 {
        return None;
    }
    let path = String::from_utf16_lossy(&buf[..len as usize]);
    Path::new(&path)
        .file_stem()
        .and_then(|s| s.to_str())
        .map(|s| s.to_string())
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
