#![cfg_attr(all(windows, not(debug_assertions)), windows_subsystem = "windows")]

mod backend;
mod discovery;
mod identity;
mod lane;
mod protocol;
mod screen;
mod server;
#[cfg(windows)]
mod tray;
mod ui;

use std::path::PathBuf;
use std::sync::Arc;

use tokio::sync::{broadcast, Mutex};

use crate::identity::Identity;
use crate::server::{print_terminal_qr, run_server, ServerState};

struct CliArgs {
    port: u16,
    ui_port: u16,
    name: String,
    state_dir: PathBuf,
    pair: bool,
}

fn parse_args() -> CliArgs {
    let mut port = 47210u16;
    let mut ui_port = 47215u16;
    let mut name = std::env::var("COMPUTERNAME")
        .or_else(|_| std::env::var("HOSTNAME"))
        .unwrap_or_else(|_| "Windows-PC".to_string());
    let mut state_dir = default_state_dir();
    let mut pair = false;

    let mut args = std::env::args().skip(1);
    while let Some(arg) = args.next() {
        match arg.as_str() {
            "--port" => {
                if let Some(p) = args.next().and_then(|v| v.parse().ok()) {
                    port = p;
                }
            }
            "--ui-port" => {
                if let Some(p) = args.next().and_then(|v| v.parse().ok()) {
                    ui_port = p;
                }
            }
            "--name" => {
                if let Some(n) = args.next() {
                    name = n;
                }
            }
            "--state-dir" => {
                if let Some(d) = args.next() {
                    state_dir = PathBuf::from(d);
                }
            }
            "--pair" => pair = true,
            _ => {}
        }
    }

    CliArgs {
        port,
        ui_port,
        name,
        state_dir,
        pair,
    }
}

fn default_state_dir() -> PathBuf {
    if let Ok(local) = std::env::var("LOCALAPPDATA") {
        PathBuf::from(local).join("ii-tools")
    } else if let Ok(home) = std::env::var("HOME") {
        PathBuf::from(home).join(".local/state/ii-tools-windows")
    } else {
        PathBuf::from(".ii-tools-windows")
    }
}

#[tokio::main(flavor = "current_thread")]
async fn main() -> Result<(), Box<dyn std::error::Error>> {
    let args = parse_args();
    let identity = Identity::load_or_create(&args.state_dir)?;
    let peers = identity.load_peers();
    let backend = backend::create_default_backend();
    let (events_tx, _) = broadcast::channel(64);
    backend.start_watchers(events_tx.clone());

    let state = Arc::new(ServerState {
        name: args.name.clone(),
        port: args.port,
        identity,
        peers: Mutex::new(peers),
        pairing: Mutex::new(None),
        backend,
        events: events_tx,
        lanes: Arc::new(lane::LaneRegistry::new()),
        screens: Arc::new(screen::ScreenRegistry::new()),
        notifications: Mutex::new(Vec::new()),
        live_updates: Mutex::new(Vec::new()),
    });

    if args.pair {
        let uri = state.open_pairing().await;
        print_terminal_qr(&uri);
    }

    let disc_fp = state.identity.fingerprint.clone();
    let disc_name = state.name.clone();
    tokio::spawn(discovery::run_discovery(args.port, disc_fp, disc_name));
    tokio::spawn(ui::run_dashboard(state.clone(), args.ui_port));

    let (quit_tx, mut quit_rx) = tokio::sync::mpsc::channel::<()>(1);
    #[cfg(windows)]
    tray::spawn_tray(args.ui_port, move || {
        let _ = quit_tx.try_send(());
    });
    #[cfg(not(windows))]
    let _ = quit_tx;

    tokio::select! {
        res = run_server(state) => res?,
        _ = quit_rx.recv() => {
            println!("[ii-tools-windows] exiting from system tray");
        }
        _ = tokio::signal::ctrl_c() => {
            println!("\n[ii-tools-windows] shutting down");
        }
    }
    Ok(())
}
