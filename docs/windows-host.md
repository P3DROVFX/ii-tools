# Suporte ao Windows 11 no ii tools (`iilink/1`)

Este documento define o contrato multiplataforma do protocolo **`iilink/1`** para que o
**ii tools** (Android, Web/PWA e Wear OS) converse nativamente com um programa host no
**Windows 11**, lado a lado com o shell Linux **ii** (Quickshell/Hyprland), sem quebrar
clientes ou shells já existentes.

---

## 1. Princípio arquitetural

O protocolo `iilink/1` já é orientado a **capacidades anunciadas no `hello`** (`caps` e
`actions`), e o app Android mantém múltiplos PCs pareados e conectados ao mesmo tempo
(`LinkHub` / `PcLink`). Por isso:

- O programa Windows 11 fala **o mesmo `iilink/1`** (TLS 1.3 + WebSocket na porta `47210`,
  descoberta UDP `iilink?` / `iilink!`, Fast Lane `IIL1`, Tailscale, PC ↔ PC `pcLink` e
  servidor Web `/web/v1`).
- **Retrocompatibilidade total:** todo campo novo em `hello` é **opcional**. Um shell Linux
  que não envia os campos novos continua se comportando exatamente como antes.
- **Wear OS e Web/PWA herdam suporte automaticamente:** o app Wear OS fala com o Android
  via flags de capacidade (`canLock`, `canMedia`, `canAudio`, `canWake`), e a PWA Web já
  filtra a interface por `hello.caps`.

---

## 2. Extensões retrocompatíveis ao `iilink/1`

Todas as extensões abaixo são aditivas e não exigem bump para `iilink/2`.

### 2.1 Identidade da plataforma no `hello`

```json
{
  "t": "hello",
  "v": 1,
  "name": "Meu-PC-Windows",
  "os": "windows",
  "host": "ii-windows",
  "caps": ["remote", "audio", "pcMedia", "clip", "clipHistory", "notifs", "notifFilter", "share", "fileLane", "power", "screen", "screenMirror", "screenWifi", "screenUdp", "screenAudio"],
  "actions": [
    {"id": "lock", "name": "Lock", "icon": "lock", "toggle": true}
  ],
  "shareTargets": ["browser", "downloads", "clip"]
}
```

| Campo | Tipo | Padrão (quando ausente) | Significado |
| --- | --- | --- | --- |
| `os` | `"linux" \| "windows" \| "macos"` | `"linux"` | Sistema operacional do host. Persistido no pareamento (`PairedPc.os`) para ícone/contexto mesmo offline. |
| `host` | `string` | `"ii-shell"` | Identificador do programa servidor (`"ii-shell"`, `"ii-windows"`, etc.). Informativo para diagnóstico e ajustes futuros. |
| `shareTargets` | `string[]` | `null` (todos os alvos do shell `ii`) | Lista explícita de alvos aceitos em `cmd share` e uploads `purpose: "share"`. Valores conhecidos: `"downloads"`, `"browser"`, `"clip"`, `"shelf"`, `"ai"`, `"note"`, `"reminder"`, `"task"`. |

### 2.2 Granularidade do Second Screen (`screenMirror` / `screenExtend`)

No shell Linux `ii` (Hyprland), a cap `"screen"` sempre habilitou tanto **Estender**
(`hyprctl output create headless`) quanto **Espelhar**. No Windows 11, **Espelhar** usa
APIs nativas (WGC / DXGI), enquanto **Estender** exige um driver de display virtual (IDD/UMDF2).

Para permitir hosts que suportam apenas um dos modos sem quebrar shells antigos:

| Caps anunciadas | Mirror habilitado? | Extend habilitado? |
| --- | --- | --- |
| `"screen"` (sem `screenMirror` nem `screenExtend`) | Sim | Sim *(compatibilidade com Linux `ii` atual)* |
| `"screen"` + `"screenMirror"` | Sim | Não |
| `"screen"` + `"screenExtend"` | Não | Sim |
| `"screen"` + `"screenMirror"` + `"screenExtend"` | Sim | Sim |

- Recursos específicos de compositor Wayland/Hyprland no Mirror (gestos de workspace,
  lançador, modo tablet, arrastar janelas flutuantes) continuam isolados atrás de
  `"screenTools"` e `"screenWindows"`, que o Windows simplesmente não anuncia.

### 2.3 Convenção de IDs no tópico `audio`

No protocolo `iilink/1`, `AudioNode.id`, `audio.out` e `audio.in` são inteiros (`Int`).
No Windows (WASAPI / Core Audio), endpoints são identificados por GUID strings e sessões
de aplicativo por GUID/PID. O host Windows deve manter um mapa estável em memória
`string_id → i32` durante a execução e enviar inteiros positivos no tópico `audio`,
mantendo 100% de compatibilidade com Android, Web e Wear OS.

O campo `ee` (EasyEffects) deve ser enviado como `null`.

---

## 3. Matriz de funcionalidades para o Windows 11

### 3.1 Fase 1 — Prioridades (MVP Windows 11)

Features essenciais com mapeamento limpo em APIs nativas Win32 / WinRT:

| Feature | Caps | APIs Windows 11 | Notas de implementação |
| --- | --- | --- | --- |
| **Clipboard (texto, imagem e histórico)** | `clip`, `clipHistory` | `AddClipboardFormatListener`, WinRT `Windows.ApplicationModel.DataTransfer.Clipboard` + `GetHistoryItemsAsync` | Sincronização bidirecional com detecção de cópia interna (sem eco). O histórico nativo do Windows (`Win+V`) mapeia direto para `clipHistory` / `clipPull` / `clipCopyPc`. |
| **Volume & Áudio** | `audio` | WASAPI / Core Audio (`IMMDeviceEnumerator`, `IAudioEndpointVolume`, `IAudioSessionManager2`) | Volume e mute da saída padrão, microfone padrão, troca de dispositivo padrão e volume/mute por aplicativo. `ee: null`. Teclas de volume do celular e coroa do Wear OS funcionam automaticamente. |
| **Mídia do PC no celular** | `pcMedia`, `handoff` | WinRT **GSMTC** (`GlobalSystemMediaTransportControlsSessionManager`) | Título, artista, álbum, capa (`pcMediaArt`), posição/seek, play/pause/next/previous. `pcLyrics` e `pcQueue` não são anunciados. |
| **Mídia do celular no PC** | `media` | Painel / tray próprio do programa Windows | Sem MPRIS no Windows; o app Windows exibe o player do celular em sua própria interface e envia `mediaCmd`. |
| **Notificações & Live Updates** | `notifs`, `notifFilter`, `live` | Windows App SDK / WinRT `ToastNotificationManager` | Popups nativos com imagem, ações e resposta rápida (`ToastTextBox`), dismiss bidirecional e histórico/Live Updates (ex.: iFood) em painel próprio do app Windows. |
| **Lock & Controle básico** | `remote` (`actions: [lock]`), `power`, `display`, `wake` | `LockWorkStation()`, `WTSRegisterSessionNotification` (`WTS_SESSION_LOCK` / `UNLOCK`), `InitiateSystemShutdownEx`, DDC/CI ou WMI `WmiMonitorBrightnessMethods`, MACs dos adaptadores para WoL | `state.on` inclui `"lock"` enquanto bloqueado. Comandos sensíveis retornam `err: "locked"`. `unlock` / `unlockBio` ficam fora. |
| **Enviar ao PC, Arquivos & Wallpaper** | `share` (`shareTargets: ["browser", "downloads", "clip"]`), `fileLane`, `shots`, `wallpaper`, `wallSync`, `wallSave` | `ShellExecute` para links, `%USERPROFILE%\Downloads` para arquivos, `SystemParametersInfo(SPI_SETDESKWALLPAPER)` | Fast Lane (`fileLane`) permite transferências até 16 GiB na velocidade máxima da rede. |

### 3.2 Fase 2 — Produtividade e Ecossistema Multi-PC

| Feature | Caps | APIs Windows 11 | Notas |
| --- | --- | --- | --- |
| **Touchpad, Teclado & Apresentador** | `touchpad`, `present` | Win32 `SendInput` (mouse relativo, wheel, `KEYEVENTF_UNICODE` e virtual keys) | Gestos de 3/4 dedos podem ser traduzidos para atalhos do Windows (`Win+Tab`, `Ctrl+Win+Left/Right`). |
| **PC ↔ PC Link (Windows ↔ Linux)** | `pcLink`, `wakeRelay` | Mesmo módulo `pclink.rs` do `ii_link` | Permite clipboard universal, envio de arquivos e Wake-on-LAN remoto entre o PC Linux `ii` e o PC Windows 11. |
| **Dados do Celular, Chamadas, Galeria & DND** | `phoneData`, `calls`, `gallery`, `dnd` | UI própria no app Windows + Windows Focus Assist (`QuietHours`) | Bateria, periféricos Bluetooth, contatos, galeria somente-leitura e controle de chamadas (atender/encerrar/silenciar/discar). |
| **Performance básica** | `perf` | PDH / WMI / DXGI / NVML | CPU, RAM, GPU, VRAM, rede e bateria. Sem MangoHud (`fps.active: false`), salvo integração futura com PresentMon/RTSS. |

### 3.3 Fase 3 — Avançado (Esforço alto / Drivers)

| Feature | Caps | Complexidade no Windows 11 |
| --- | --- | --- |
| **Mirror (Espelhar tela + áudio)** | `screen`, `screenMirror`, `screenWifi`, `screenUdp`, `screenAudio` | **Média-alta.** Captura via **Windows.Graphics.Capture (WGC)** ou **DXGI Desktop Duplication**, encode por hardware (**NVENC / AMF / QuickSync** via Media Foundation ou `ffmpeg`), áudio via **WASAPI Loopback** e toque via `SendInput` / `InjectTouchInput`. Reutiliza integralmente o protocolo UDP + AES-256-GCM + Reed–Solomon já existente. |
| **Arquivos do celular (SFTP)** | `files` | **Média.** Sem `sshfs` nativo no Windows; preferir cliente SFTP embutido na UI do app Windows em vez de exigir WinFsp + SSHFS-Win. |
| **Webcam virtual** | `camera` | **Alta.** Exige virtual camera driver (`MFCreateVirtualCamera` no Windows 11 ou integração com OBS Virtual Camera). |
| **Microfone virtual** | `mic` | **Alta.** Exige driver de áudio virtual (ex.: VB-Cable ou driver virtual WASAPI/APO). |
| **Extend (Monitor virtual)** | `screenExtend` | **Muito alta.** Exige Indirect Display Driver (IDD / UMDF2) assinado. |
| **Desbloqueio remoto** | `unlock`, `unlockBio` | **Muito alta.** Exige Windows Credential Provider (DLL C++ no Winlogon). Não recomendado inicialmente. |
| **Áudio de chamadas via BT HFP** | — | **Muito alta.** Windows 11 restringe o papel HFP-HF para apps de terceiros. |

### 3.4 Exclusivos do Shell Linux `ii` (Não portar)

Estes recursos dependem do Hyprland ou de módulos internos do Quickshell `ii` e ficam
automaticamente ocultos no app quando o host não os anuncia:

- `workspaces` (workspaces 1–10 do Hyprland)
- `modes`, `presets`, `modeActions` (Modes & Routines e presets de tema do shell `ii`)
- Ações de shell: `lockAod`, `oledSaver`, `mediaMode`, `scratchpad`
- `deck`, `deckFocus` (catálogo de gestos/ações do Hyprland/ii) *(opcionalmente o Windows pode no futuro oferecer um deck próprio só de atalhos/apps)*
- `draw` (LiveDraw overlay do shell)
- `shareTargets`: `ai`, `note`, `reminder`, `task`, `shelf`
- `audio.ee` (EasyEffects)
- `focus`, `pcLive` (Clock app / Pomodoro / gravação do shell)
- `pcLyrics`, `pcQueue` (`LyricsService` e `ii Music`)
- `screenTools`, `screenWindows` (gestos de workspace, modo tablet e janelas flutuantes do Hyprland)
- `calendar` (Timetable), `usage` (Usage app), `vitals` (ii Vitals), `voice` (Discord overlay)

---

## 4. Reaproveitamento do núcleo Rust (`ii_link`)

Grande parte do helper Rust atual (`scripts/iiLink/ii_link_src`) já é independente de Linux:

- **Reaproveitável diretamente:** `main.rs` (TLS 1.3, WebSocket `/iilink/1`, pareamento, UDP discovery, beacon `iilink!`), `lane.rs` (Fast Lane), `pclink.rs` (PC ↔ PC), `udp.rs` (AES-GCM + Reed–Solomon), `web.rs`, `webtls.rs`, `websetup.rs`, `mdns.rs`, `files.rs`, `gallery.rs`.
- **Substituir por backends Windows:** `input.rs` → `SendInput`, `screen.rs` → WGC/DXGI + Media Foundation/ffmpeg + WASAPI Loopback, `camera.rs` / `mic.rs` (Fase 3), `mpris.rs` → GSMTC/UI, `icons.rs` → fonte Material Symbols empacotada.

---

## 5. Comportamento nos clientes (`Android`, `Web/PWA`, `Wear OS`)

- **Android (`app/`):**
  - `PairedPc` guarda `os` (`linux` / `windows` / `macos`) para exibir ícone/subtítulo corretos no seletor de PCs mesmo offline.
  - `HomeScreen` oculta automaticamente cards cuja cap não foi anunciada (`workspaces`, `modes`, `presets`, `deck`, `screen`, `camera`, `mic`, `pcMedia`, `pcLive`, etc.).
  - `ToolsScreen` destaca apenas as ferramentas suportadas pelo PC selecionado quando online, agrupando as demais separadamente (ferramentas locais como Wear OS e Relay permanecem sempre acessíveis).
  - `SecondScreenScreen` habilita/oculta **Estender** e **Espelhar** de forma independente conforme `screenExtend` / `screenMirror`.
  - `ShareScreen` filtra os alvos de envio com base em `hello.shareTargets` (mantendo todos quando ausente).
- **Web/PWA (`web/`):**
  - Mesmas regras de `hello.os`, `hello.shareTargets` e `screenMirror` / `screenExtend` aplicadas em `HomeScreen`, `ToolsScreen`, `ScreenScreen` e `SendScreen`.
- **Wear OS (`wear/`):**
  - Já é agnóstico de SO; PCs Windows aparecem no seletor e suportam mídia, coroa de volume, mute, lock e Wake-on-LAN sem alteração no módulo `:wear`.
