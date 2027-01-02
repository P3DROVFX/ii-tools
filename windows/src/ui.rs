//! The WinUI 3 process exists only while its window is open. Messages cross the
//! inherited stdin/stdout pipes, never a loopback port or command-line secret.
use std::process::{ExitStatus, Stdio};
use std::sync::Arc;
use std::time::Duration;

use qrcodegen::{QrCode, QrCodeEcc};
use serde::Deserialize;
use serde_json::{json, Value};
use tokio::io::{AsyncBufReadExt, AsyncWriteExt, BufReader};
use tokio::process::Command;
use tokio::sync::mpsc;
use windows::Win32::System::Threading::CREATE_NO_WINDOW;
use windows::Win32::UI::WindowsAndMessaging::AllowSetForegroundWindow;

use crate::backend::windows::update as github;
use crate::identity::now_ms;
use crate::server::ServerState;
use crate::settings::Feature;
use crate::tray::{self, Action};
use crate::update::{self, Updates};

#[derive(Deserialize)]
#[serde(tag = "action", rename_all = "camelCase")]
enum Request {
    Pair,
    CancelPairing,
    Forget {
        id: String,
    },
    Dismiss {
        id: String,
        key: String,
    },
    Media {
        id: String,
        source: String,
        command: String,
    },
    Set {
        feature: Feature,
        on: bool,
    },
    Startup {
        on: bool,
    },
    StopMirror,
    CheckUpdates {
        on: bool,
    },
    OpenUpdate,
}

fn apply(state: &Arc<ServerState>, updates: &Updates, request: Request) -> std::io::Result<()> {
    match request {
        Request::Pair => {
            state.open_pairing();
        }
        Request::CancelPairing => state.cancel_pairing(),
        Request::Forget { id } => state.unpair(&id)?,
        Request::Set { feature, on } => state.set_feature(feature, on)?,
        Request::Startup { on } => {
            tray::set_startup(on, state.port)?;
            state.changed();
        }
        Request::StopMirror => {
            state.screens.stop(None, true);
            state.changed();
        }
        Request::CheckUpdates { on } => {
            updates.set_auto(on)?;
            state.changed();
        }
        Request::OpenUpdate => {
            if updates.available().is_some() {
                let _ = state.backend.open_url(update::PAGE);
            }
        }
        Request::Dismiss { id, key } => {
            if !state.devices.dismiss(state, &id, &key) {
                return Err(offline());
            }
        }
        Request::Media {
            id,
            source,
            command,
        } => {
            if !state.devices.media_command(&id, &source, &command) {
                return Err(offline());
            }
        }
    }
    Ok(())
}

fn offline() -> std::io::Error {
    std::io::Error::other(tray::local(
        "Phone unavailable. Try again when connected.",
        "Celular indisponível. Tente de novo quando ele se conectar.",
    ))
}

#[derive(Default)]
struct PairingCode {
    expires: u64,
    data: Value,
}

impl PairingCode {
    fn current(&mut self, state: &ServerState) -> &Value {
        let pairing = state.pairing.lock().unwrap();
        let Some(window) = pairing.as_ref().filter(|w| w.expires_ms > now_ms()) else {
            *self = Self::default();
            return &self.data;
        };
        if self.expires != window.expires_ms {
            let uri = state.pair_uri_for(&window.secret);
            if let Ok(qr) = QrCode::encode_text(&uri, QrCodeEcc::Low) {
                // Include the four-module quiet zone, white in both Windows themes.
                let side = qr.size() + 8;
                let mut bits = String::with_capacity((side * side) as usize);
                for y in 0..side {
                    for x in 0..side {
                        bits.push(if qr.get_module(x - 4, y - 4) {
                            '1'
                        } else {
                            '0'
                        });
                    }
                }
                self.expires = window.expires_ms;
                self.data = json!({"bits":bits, "side":side, "expires":self.expires, "uri":uri});
            }
        }
        &self.data
    }
}

fn snapshot(state: &ServerState, updates: &Updates, code: &mut PairingCode) -> Value {
    let peers = state.peers.lock().unwrap();
    let devices = state.devices.snapshot(&peers, state.screens.active_owner());
    drop(peers);
    let settings = state.settings.borrow();
    let features = Feature::ALL
        .iter()
        .map(|&f| json!({"key":f,"label":f.label(tray::pt()),"on":settings.enabled(f)}))
        .collect::<Vec<_>>();
    json!({
        "name":state.name, "version":env!("CARGO_PKG_VERSION"), "port":state.port,
        "fingerprint":state.identity.fingerprint, "devices":devices,
        "features":features, "startup":tray::startup(), "pairing":code.current(state),
        "update":updates.available(), "checkUpdates":updates.auto(),
    })
}

fn check_exit(status: ExitStatus) -> std::io::Result<()> {
    if status.success() {
        return Ok(());
    }
    let message = tray::local(
        "The WinUI 3 window could not run. Use Windows 10 (1809+) or 11 x64 and the complete ii tools package.",
        "Não foi possível executar a janela WinUI 3. Use o Windows 10 (1809+) ou 11 x64 e o pacote completo do ii tools.",
    );
    Err(std::io::Error::other(format!("{message}\n\n{status}")))
}

async fn window(
    state: Arc<ServerState>,
    updates: Arc<Updates>,
    mut show: mpsc::UnboundedReceiver<bool>,
) -> std::io::Result<()> {
    let program = std::env::current_exe()?
        .with_file_name("ui")
        .join("ii-tools-ui.exe");
    if !program.is_file() {
        return Err(std::io::Error::other(tray::local(
            "The ui folder is missing. Extract the entire ii tools ZIP or reinstall the app.",
            "A pasta ui está faltando. Extraia o ZIP inteiro do ii tools ou reinstale o aplicativo.",
        )));
    }
    let mut child = Command::new(program)
        .arg("--stdio")
        .stdin(Stdio::piped())
        .stdout(Stdio::piped())
        .creation_flags(CREATE_NO_WINDOW.0)
        .kill_on_drop(true)
        .spawn()?;
    let mut lines = BufReader::new(child.stdout.take().unwrap()).lines();
    let mut input = child.stdin.take().unwrap();
    let mut changes = state.updates.subscribe();
    let mut code = PairingCode::default();
    loop {
        let message = tokio::select! {
            biased;
            result = child.wait() => return check_exit(result?),
            line = lines.next_line() => {
                let Some(line) = line? else { break };
                let Ok(request) = serde_json::from_str(&line) else { continue };
                match apply(&state, &updates, request) {
                    Ok(_) => continue,
                    Err(e) => json!({"error":e.to_string()}),
                }
            }
            open = show.recv() => {
                let Some(pair) = open else { return Ok(()) };
                if let Some(pid) = child.id() { unsafe { let _ = AllowSetForegroundWindow(pid); } }
                if pair { state.open_pairing(); }
                let mut msg = snapshot(&state, &updates, &mut code);
                msg["activate"] = json!(true);
                msg
            }
            _ = changes.changed() => snapshot(&state, &updates, &mut code),
        };
        if !message["error"].is_null() {
            state.changed();
        } else {
            changes.borrow_and_update();
        }
        let mut line = serde_json::to_vec(&message)?;
        line.push(b'\n');
        if let Err(e) = input.write_all(&line).await {
            if e.kind() == std::io::ErrorKind::BrokenPipe {
                break;
            }
            return Err(e);
        }
    }
    // An early runtime failure can close stdout before the process is signalled.
    drop(input);
    check_exit(tokio::time::timeout(Duration::from_secs(5), child.wait()).await??)
}

pub async fn run(
    state: Arc<ServerState>,
    background: bool,
    pair: bool,
) -> Result<(), Box<dyn std::error::Error>> {
    let (send, mut actions) = mpsc::unbounded_channel();
    let updates = Arc::new(Updates::load(&state.identity.state_dir, env!("CARGO_PKG_VERSION")));
    tokio::spawn(check_updates(state.clone(), updates.clone()));
    let _tray = tray::start(state.settings.subscribe(), send.clone())?;
    if !background || pair {
        send.send(if pair { Action::Pair } else { Action::Open })?;
    }
    let mut panel: Option<mpsc::UnboundedSender<bool>> = None;
    while let Some(action) = actions.recv().await {
        let result = match action {
            Action::Open | Action::Pair => {
                let pair = matches!(action, Action::Pair);
                if panel.as_ref().is_some_and(|p| p.send(pair).is_ok()) {
                    continue;
                }
                let (tx, rx) = mpsc::unbounded_channel();
                tx.send(pair)?;
                panel = Some(tx);
                let (state, updates) = (state.clone(), updates.clone());
                tokio::spawn(async move {
                    let result = window(state.clone(), updates, rx).await;
                    state.cancel_pairing();
                    if let Err(e) = result {
                        report(e);
                    }
                });
                Ok(())
            }
            Action::Startup(on) => tray::set_startup(on, state.port).map(|_| state.changed()),
            Action::Toggle(feature) => {
                let on = !state.settings.borrow().enabled(feature);
                state.set_feature(feature, on)
            }
            Action::Quit => break,
        };
        if let Err(e) = result {
            report(e);
        }
    }
    Ok(())
}

/// Not right at the start: Windows is busy enough at sign-in. A failed check, without a
/// network for example, gets another try an hour later.
async fn check_updates(state: Arc<ServerState>, updates: Arc<Updates>) {
    let mut wait = Duration::from_secs(60);
    loop {
        tokio::time::sleep(wait).await;
        wait = Duration::from_secs(60 * 60);
        if !updates.due(now_ms()) {
            continue;
        }
        let answer = tokio::task::spawn_blocking(github::ask_github).await;
        match answer {
            Ok(Ok(answer)) => {
                if let Some(version) = updates.answered(&answer, now_ms()) {
                    let notice = version.clone();
                    match tokio::task::spawn_blocking(move || github::notify(&notice)).await {
                        Ok(Ok(true)) => updates.told(&version),
                        // The bar in the window tells it too, and the next check tries again.
                        Ok(Ok(false)) => eprintln!("[update] notifications are off"),
                        Ok(Err(e)) => eprintln!("[update] cannot show the notice: {e}"),
                        Err(_) => {}
                    }
                }
                state.changed();
            }
            Ok(Err(e)) => eprintln!("[update] cannot ask GitHub: {e}"),
            Err(_) => {}
        }
    }
}

fn report(error: std::io::Error) {
    // A modal error dialog must not hold up the tray and the other windows.
    std::thread::spawn(move || tray::error(&error.to_string()));
}
