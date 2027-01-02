# Suporte ao Windows 10 e 11 no ii tools (`iilink/1`)

O [aplicativo para Windows 10 (1809+) e 11 x64](../windows/README.md) conecta o Android pelo
mesmo protocolo do shell ii. O celular pode manter um PC Linux e um PC Windows
conectados ao mesmo tempo. Cada um anuncia seus recursos no `hello`.

## 1. Arquitetura

- **Host** — `ii-tools-windows.exe` mantém a bandeja Win32, a identidade e os
  pares. Usa WebSocket sobre TLS em `/iilink/1`, descoberta UDP na mesma porta
  e Fast Lane `IIL1` e `IIU1`. Sem pares e fora do pareamento, os listeners ficam fechados.
- **Janela** — `ui/ii-tools-ui.exe` usa WPF para .NET Framework 4.8. O host abre uma
  única janela sob demanda e transmite mudanças por pipes herdados. Não há painel
  HTTP ou servidor de interface. O processo WPF termina ao fechar a janela.
- **Pareamento** — O QR inclui endereços, porta, impressão digital SHA-256 do
  certificado e segredo de uso único. O host invalida o segredo em cinco minutos,
  ao parear ou ao sair do pareamento. O Android fixa o certificado e o PC salva
  o hash do token para reconexões.
- **Preferências** — A bandeja e a janela gravam o mesmo `settings.json`.
  Os oito controles valem para todos os pares e atualizam o `hello` em tempo real.
  O host verifica as permissões também ao tratar comandos e transferências.
  Iniciar com o Windows é uma preferência do usuário em `HKCU`.
- **Clientes** — Wear OS acessa o PC por meio do Android. A PWA usa o servidor
  web do shell Linux, ausente no programa Windows.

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
  "caps": [
    "quiet", "notifs", "live", "clip", "clipHistory", "share", "fileLane", "fileLaneUdp",
    "wallpaper", "phoneData", "media", "audio", "pcMedia", "remote", "touchpad", "present",
    "screen", "screenMirror", "screenWifi", "power", "wakeRelay", "wakeAck"
  ],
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
(`hyprctl output create headless`) quanto **Espelhar**. No Windows, **Espelhar** usa
a tela principal do Windows via GDI. A versão atual não cria uma saída virtual.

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

### 2.3 Fluxo de vídeo

O Android solicita `screen` com `a: "start"`, `mode: "mirror"`, resolução relativa,
fps, bitrate em Mbps e ajuste adaptativo. O host responde, por exemplo, com

```json
{
  "t": "screen", "state": "ready", "mode": "mirror", "transport": "wifi",
  "token": "<token da sessão>", "output": "DISPLAY1", "screens": 1,
  "w": 1920, "h": 1080
}
```

`transport: "wifi"` seleciona o cliente `ScreenSocket` do Android. Ele abre
`/iilink/1/screen` na mesma porta TLS e envia `hello` com o token. Só então o
Windows cria a superfície GDI e o codificador OpenH264 em uma thread dedicada.
Uma sessão ocupa a tela por vez. A conexão de controle pode cancelar o vídeo
a qualquer momento. Após uma queda do canal de vídeo, o mesmo cliente tem
dez segundos para reconectar com o token anterior.

Uma mensagem binária carrega um byte de tipo, um timestamp de oito bytes em
microssegundos, em ordem de rede, e o payload Annex B. O tipo 0 leva SPS/PPS,
o tipo 2 um quadro-chave e o tipo 1 um quadro dependente. Todas as fatias de uma
imagem vão juntas. O canal aceita `ping`, `idr` e `quality` com bitrate em bits/s.
Os comandos de toque e teclado exigem **Controle remoto**. O host encerra o fluxo
ao bloquear a sessão do Windows, desparear, perder o link ou desativar a permissão.

O limite é 1920 × 1080 em paisagem ou 1080 × 1920 em retrato e 60 fps.
A taxa efetiva depende da máquina e da rede. O Android oculta as opções de USB,
HEVC e extensão ao selecionar o Windows, sem sobrescrever a preferência do Linux.

### 2.4 IDs de áudio

O host mapeia os IDs de dispositivos WASAPI e os PIDs das sessões para inteiros
positivos durante a execução. No tópico `audio`, os campos `out` e `in` referenciam
esses IDs e `ee` vale `null`. O controle de volume e mudo inclui os aplicativos.
A troca do dispositivo padrão pelo celular retorna `unsupported`.

## 3. Recursos

### 3.1 Disponíveis

| Permissão | Capacidades | Implementação |
| --- | --- | --- |
| Notificações | `notifs`, `live` | Avisos WinRT e listas por celular. `notifAct` dispensa a notificação no Android. |
| Área de transferência | `clip`, `clipHistory` | Texto Unicode com supressão de eco. Histórico do host em memória com até 100 entradas e 2 MiB. |
| Arquivos e links | `share`, `fileLane`, `fileLaneUdp`, `wallpaper` | HTTP(S), Downloads e papel de parede. Até 64 MiB por WebSocket ou 16 GiB via Fast Lane, [por UDP](fast-lane-udp.md) quando a rede deixa. |
| Status e mídia do celular | `phoneData`, `media` | Bateria, rede e `mediaCmd` para o reprodutor Android. |
| Áudio e mídia do PC | `audio`, `pcMedia` | WASAPI e GSMTC. A consulta de áudio e mídia é suspensa sem clientes. O modo `quiet` mantém as atualizações de mídia. |
| Controle remoto | `remote`, `touchpad`, `present` | Entrada via `SendInput`, apresentação e ação `lock`. |
| Espelhamento | `screen`, `screenMirror`, `screenWifi` | H.264 integrado por WebSocket. |
| Energia | `power`, `wakeRelay`, `wakeAck` | Desligar, reiniciar e encaminhar Wake-on-LAN. `hello.wake` lista MACs e endereços de broadcast. |

### 3.2 Possíveis extensões

Ficam para outras etapas a área de transferência de imagens, respostas a
notificações, chamadas, galeria, foco e DND, dados de desempenho, servidor web,
SFTP e conexão direta entre PCs. O cliente não deve inferir esses recursos a
partir da versão do Windows.

### 3.3 Vídeo e dispositivos virtuais

Para uma versão futura, avaliar captura DXGI ou Windows.Graphics.Capture,
codificação por hardware, áudio WASAPI loopback e vídeo UDP. Estender a tela,
webcam, microfone virtual e desbloqueio remoto precisam de integração adicional
com o Windows. Nenhum desses recursos é anunciado na versão atual.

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

## 4. Organização e verificação

Em [windows/src](../windows/src), `server.rs` trata o link, `settings.rs` define
as permissões e `devices.rs` isola cada sessão. `tray.rs` e `ui.rs` lidam com a
bandeja e a [janela WPF](../windows/ui). `screen.rs` e `lane.rs` servem os canais
de vídeo e transferência. As APIs de plataforma ficam em `backend/windows`.

O teste de integração usa o backend simulado em todas as plataformas. Ele
negocia TLS, pareia, abre o canal de vídeo, decodifica um quadro gerado em
memória e verifica desativação, envio de arquivos, notificações, bloqueio
e reconexão. O teste de empacotamento abre e fecha a janela duas vezes com
um diretório de dados temporário. A captura GDI real, o desempenho e o toque
precisam de validação em Windows 10 e 11 com um celular.
