# ii tools — Windows 11 Host (`ii-tools-windows`)

Programa host nativo em Rust para **Windows 11** que implementa o protocolo **`iilink/1`**
(documentado em [docs/windows-host.md](../docs/windows-host.md) e no `PROTOCOL.md` do shell `ii`).

Permite conectar o app **Android**, **Wear OS** e a **PWA Web** diretamente a um PC Windows 11
com o mesmo TLS 1.3 WebSocket (certificado fixado por SHA-256), descoberta UDP na LAN,
pareamento por QR (`iilink://pair?v=1&…`), Fast Lane (`IIL1`), System Tray nativo e controle
de múltiplas máquinas lado a lado com o Linux `ii`.

## O que já está implementado

- **Conexão & Segurança (`iilink/1`):** TLS 1.3 ECDSA P-256, pinning SHA-256, pareamento por QR
  (`iilink://pair?v=1&…`), descoberta UDP (`iilink?` / `iilink!`), `quiet` (economia de bateria
  com tela apagada) e `hello` com `os: "windows"`, `host: "ii-windows"` e `shareTargets`.
- **System Tray + Painel local (`http://127.0.0.1:47215`):** ícone na bandeja do Windows 11
  (`Shell_NotifyIconW`, sem janela de console em build release) + painel local com QR SVG,
  dispositivos pareados (revogação), notificações do celular (com dismiss bidirecional) e
  Live Updates.
- **Clipboard & Histórico (`clip`, `clipHistory`):** Win32 `CF_UNICODETEXT` + `AddClipboardFormatListener`
  com supressão de eco e histórico (`clipPull`, `clipCopyPc`).
- **Áudio & Volume por app (`audio`):** WASAPI / Core Audio (`IMMDeviceEnumerator`, `IAudioEndpointVolume`,
  `IAudioSessionManager2` + `ISimpleAudioVolume` por aplicativo) com watcher de alterações.
- **Mídia do PC (`pcMedia`):** WinRT GSMTC (`play`, `pause`, `toggle`, `next`, `previous`, `seek`,
  título/artista/álbum/posição) com watcher de alterações.
- **Notificações & Live Updates (`notifs`, `live`):** WinRT `ToastNotificationManager` com dismiss
  bidirecional (`notifAct`) e visualização no painel local.
- **Lock, Energia & Wake-on-LAN (`remote`, `power`, `wake`, `wakeRelay`, `wakeAck`):**
  `LockWorkStation()`, watcher WTS (`WTS_SESSION_LOCK`/`UNLOCK`), `poweroff`/`reboot`, descoberta
  de MACs para acordar o Windows e relay WoL (`wakeFor`) para acordar outros PCs na LAN.
- **Enviar ao PC, Arquivos & Wallpaper (`share`, `fileLane`, `wallpaper`):** links no navegador
  (`ShellExecuteW`), arquivos em `%USERPROFILE%\Downloads` via WebSocket (até 64 MiB) ou
  **Fast Lane `IIL1`** (até 16 GiB), e wallpaper via `SPI_SETDESKWALLPAPER`.
- **Touchpad, Teclado & Apresentador (`touchpad`, `present`):** Win32 `SendInput` (cursor,
  scroll 2 dedos, tap-to-click, texto Unicode e atalhos com modificadores).
- **Screen Mirror (`screen`, `screenMirror`, `screenWifi`):** WebSocket lateral `/iilink/1/screen`,
  captura/encode H.264 via `ffmpeg` (`h264_nvenc`/`h264_amf`/`h264_qsv`/`libx264`) e toque
  absoluto via `SendInput`. **Extend** fica automaticamente oculto no Android/Web.

## Arquitetura

```text
windows/src/
├── main.rs            # CLI (--port, --ui-port, --name, --state-dir, --pair) e ciclo de vida
├── identity.rs        # Identidade ECDSA P-256 (cert.der / key.der), SHA-256 e peers.json
├── protocol.rs        # Mensagens iilink/1 e HostEvent
├── discovery.rs       # Descoberta UDP (iilink?), beacon (iilink!), MACs WoL e wakeFor
├── lane.rs            # Fast Lane IIL1 (transferência TLS direta até 16 GiB)
├── screen.rs          # WebSocket /iilink/1/screen, parser Annex-B H.264 e input binário
├── server.rs          # Servidor TLS 1.3 + WebSocket (/iilink/1), pareamento, roteamento e testes E2E
├── ui.rs              # Painel local HTTP (127.0.0.1:47215) com QR SVG, peers e notificações
├── tray.rs            # System Tray nativo do Windows 11 (Shell_NotifyIconW)
└── backend/
    ├── mod.rs         # Trait PlatformBackend + StubBackend (para dev/testes no Linux)
    └── windows/       # Implementações nativas Win32 / WinRT (cfg(windows))
        ├── mod.rs
        ├── audio.rs          # WASAPI / Core Audio (dispositivos + volume por app)
        ├── clipboard.rs      # Win32 Clipboard listener + histórico
        ├── input.rs          # Win32 SendInput (touchpad, teclado Unicode, apresentador)
        ├── media.rs          # WinRT GSMTC
        ├── notifications.rs  # WinRT ToastNotificationManager
        ├── screen.rs         # Métricas de monitor e toque absoluto
        ├── share.rs          # ShellExecuteW, Downloads e SPI_SETDESKWALLPAPER
        └── system.rs         # LockWorkStation, WTS lock watcher e energia
```

## Desenvolvimento e testes no Linux (`StubBackend`)

O programa compila e roda no Linux usando `StubBackend` (anunciando `os: "windows"` e
`host: "ii-windows"`), com painel web em `http://127.0.0.1:47215` e pareamento real com o app Android:

```sh
cd windows
cargo test
cargo run -- --pair --name "Windows-Dev"
```

## Compilação no Windows 11 (ou via GitHub Actions)

O workflow [.github/workflows/windows-host.yml](../.github/workflows/windows-host.yml) compila
automaticamente o binário `ii-tools-windows.exe` em `windows-latest` (MSVC) e publica o artefato.

Para compilar localmente no Windows 11 (com Rust MSVC + Windows SDK):

```powershell
cd windows
cargo build --release
.\target\release\ii-tools-windows.exe
```

> **Firewall do Windows:** liberar `47210/TCP` e `47210/UDP` na rede privada para descoberta e
> conexão na LAN. Para **Mirror**, ter `ffmpeg.exe` no `PATH`.
