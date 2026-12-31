#![cfg_attr(all(windows, not(debug_assertions)), windows_subsystem = "windows")]

mod backend;
#[cfg(any(windows, test))]
mod blocking;
mod devices;
mod discovery;
mod identity;
mod lane;
mod lane_udp;
mod protocol;
mod screen;
mod server;
mod settings;
mod store;
#[cfg(windows)]
mod tray;
#[cfg(windows)]
mod ui;
#[cfg(any(windows, test))]
mod update;

use std::path::PathBuf;
use std::sync::Arc;

use crate::identity::Identity;
use crate::server::{run_server, ServerState};

struct CliArgs {
    port: u16,
    background: bool,
    name: String,
    state_dir: PathBuf,
    pair: bool,
    quit: bool,
}

fn parse_args() -> CliArgs {
    let mut port = 47210u16;
    let mut background = false;
    let mut name = std::env::var("COMPUTERNAME")
        .or_else(|_| std::env::var("HOSTNAME"))
        .unwrap_or_else(|_| "Windows-PC".to_string());
    let mut state_dir = default_state_dir();
    let mut pair = false;
    let mut quit = false;

    let mut args = std::env::args().skip(1);
    while let Some(arg) = args.next() {
        match arg.as_str() {
            "--port" => {
                if let Some(p) = args.next().and_then(|v| v.parse().ok()) {
                    port = p;
                }
            }
            "--background" => background = true,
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
            "--quit" => quit = true,
            _ => {}
        }
    }

    CliArgs {
        port,
        background,
        name,
        state_dir,
        pair,
        quit,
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

#[tokio::main(flavor = "multi_thread", worker_threads = 4)]
async fn main() {
    if let Err(e) = run().await {
        #[cfg(windows)]
        tray::error(&e.to_string());
        eprintln!("ii tools: {e}");
        std::process::exit(1);
    }
}

async fn run() -> Result<(), Box<dyn std::error::Error>> {
    let args = parse_args();
    if args.quit {
        #[cfg(windows)]
        tray::quit_existing()?;
        return Ok(());
    }
    #[cfg(windows)]
    let Some(_instance) = tray::instance(args.background, args.pair)?
    else {
        return Ok(());
    };
    let identity = Identity::load_or_create(&args.state_dir)?;
    let state = ServerState::new(
        args.name,
        args.port,
        identity,
        backend::create_default_backend(),
    )?;
    #[cfg(windows)]
    let desktop = ui::run(state.clone(), args.background, args.pair);
    #[cfg(not(windows))]
    let desktop = {
        let _ = args.background;
        if args.pair {
            server::print_terminal_qr(&state.open_pairing());
        }
        std::future::pending::<Result<(), Box<dyn std::error::Error>>>()
    };
    tokio::select! {
        res = serve_while_needed(state) => res?,
        res = desktop => res?,
        _ = tokio::signal::ctrl_c() => {}
    }
    Ok(())
}

// No discovery broadcasts or open ports before the first pairing request.
async fn serve_while_needed(state: Arc<ServerState>) -> Result<(), Box<dyn std::error::Error>> {
    let mut wanted = state.wanted.subscribe();
    loop {
        wanted.wait_for(|&on| on).await?;
        tokio::select! {
            res = run_server(state.clone()) => res?,
            _ = async {
                discovery::run_discovery(state.clone()).await;
                // Failed UDP bind needn't prevent direct connections to the QR addresses.
                std::future::pending::<()>().await;
            } => unreachable!(),
            _ = wanted.wait_for(|&on| !on) => {}
        }
    }
}
