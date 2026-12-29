# ii tools — Windows 11 Host (`ii-tools-windows`)

Programa host nativo em Rust para **Windows 11** que implementa o protocolo **`iilink/1`**
(documentado em [docs/windows-host.md](../docs/windows-host.md) e no `PROTOCOL.md` do shell `ii`).

Permite conectar o app **Android**, **Wear OS** e a **PWA Web** diretamente a um PC Windows 11
com o mesmo TLS 1.3 WebSocket (certificado fixado por SHA-256), descoberta UDP na LAN,
pareamento por QR (`iilink://pair?v=1&…`) e controle de múltiplas máquinas lado a lado com o
Linux `ii`.

## Arquitetura

```text
windows/src/
├── main.rs            # CLI (--port, --name, --state-dir, --pair) e ciclo de vida
├── identity.rs        # Identidade ECDSA P-256 (cert.der / key.der), SHA-256 e peers.json
├── protocol.rs        # Mensagens iilink/1 (hello com os="windows", state, audio, pcMedia, clip, cmd/ok/err)
├── discovery.rs       # Descoberta UDP (iilink?) e anúncio de subida (iilink!)
├── server.rs          # Servidor TLS 1.3 + WebSocket (/iilink/1), janela de pareamento e roteamento de comandos
└── backend/
    ├── mod.rs         # Trait PlatformBackend + StubBackend (para dev/testes no Linux)
    └── windows/       # Implementações nativas Win32 / WinRT (cfg(windows))
        ├── mod.rs     # WindowsBackend agregador
        ├── clipboard.rs      # Win32 Clipboard listener + WinRT Clipboard History (Win+V)
        ├── audio.rs          # WASAPI / Core Audio (saídas, entradas, volume por app)
        ├── media.rs          # WinRT GSMTC (pcMedia) + painel de mídia do celular
        ├── notifications.rs  # WinRT ToastNotifications + Live Updates
        ├── system.rs         # LockWorkStation, WTS lock state, power, display, WoL
        ├── share.rs          # Abrir links (ShellExecute), Downloads, Wallpaper
        └── screen.rs         # Fase 3: Mirror (WGC/DXGI + NVENC/AMF/QSV + WASAPI Loopback)
```

## Desenvolvimento e testes no Linux (StubBackend)

O esqueleto compila e roda no Linux usando `StubBackend` (anunciando `os: "windows"` e
`host: "ii-windows"`), permitindo testar pareamento real com o app Android, descoberta UDP,
estado de bloqueio, áudio simulado, mídia simulada e clipboard antes mesmo de abrir o Windows:

```sh
cd windows
cargo test
cargo run -- --pair --name "Windows-Dev"
```

Isso imprime o QR code `iilink://pair?v=1&…` no terminal e abre a porta TLS `47210`.

## Compilação no Windows 11

No Windows 11 (com Rust MSVC + Windows SDK instalados):

```powershell
cd windows
cargo build --release
.\target\release\ii-tools-windows.exe --pair
```

> **Firewall do Windows:** liberar `47210/TCP` e `47210/UDP` na rede privada para o app
> Android descobrir e conectar pela LAN.

## Fases de implementação

1. **Fase 1 (Prioridade — MVP Windows 11):** `clipboard`, `audio` (WASAPI), `pcMedia` (GSMTC),
   `notifs`/`live` (Toast + painel), `remote` (`lock`) + `power`, `share` (`browser`/`downloads`),
   `wallpaper` e `fileLane`.
2. **Fase 2 (Produtividade):** `touchpad`/`present` (`SendInput`), `pcLink` (clipboard universal
   Windows ↔ Linux `ii`), `phoneData`/`calls`/`gallery`/`dnd`, `perf` básica.
3. **Fase 3 (Avançado):** `screenMirror` + `screenAudio` (WGC/DXGI + WASAPI Loopback + UDP FEC),
   SFTP embutido, `camera` (`MFCreateVirtualCamera`), `mic` virtual e UI tray/WebView2.
