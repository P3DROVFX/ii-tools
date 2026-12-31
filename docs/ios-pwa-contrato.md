# Contrato do acesso web (`/web/v1`)

Detalha a arquitetura de [ios-pwa.md](ios-pwa.md) para quem implementa. São três partes, e
cada uma só conhece este contrato:

- **Helper** (`ii_link`, `web.rs`): HTTP e WebSocket em loopback, sessões, filtro de mensagens.
- **Shell** (`services/IiWebService.qml` + `IiLinkService.qml`): decide o que cada mensagem faz.
- **PWA** (`web/` neste repositório): a interface.

## Decisões

1. **HTTPS vem do Tailscale Serve** ou do [certificado próprio](ios-pwa-certificado.md), o padrão. O helper escuta HTTP só em `127.0.0.1:<webPort>`
   (padrão 47211). O Safari vê um certificado confiável em `https://<host>.<tailnet>.ts.net`.
   A porta nativa 47210, o pareamento e o protocolo Android não mudam.
2. **Um aparelho web não é um celular.** Ele nunca entra em `peers.json`, `conns`,
   `IiLinkService.peers` nem `IiLinkService.connections`, porque dali saem chamadas,
   notificações, contatos e galeria. Seu id tem o prefixo `web:` (como `pc:` já faz).
3. **O protocolo depois de autenticado é o `iilink/1`** (PROTOCOL.md), filtrado.
4. **Desbloquear pelo aparelho web existe, com chave própria, desligada por padrão**
   (`iiTools.web.unlock`). Isto substitui o que ios-pwa.md dizia sobre não expor `unlock`.
   `unlockBio` nunca é exposto: não há como o PC verificar a biometria do iPhone.
5. O JavaScript nunca vê uma credencial: a sessão é um cookie HttpOnly.

## HTTP

Toda resposta leva `Cache-Control: no-store` (exceto `/assets/*`, com hash no nome:
`public, max-age=31536000, immutable`), `X-Content-Type-Options: nosniff`,
`Referrer-Policy: no-referrer` e a CSP
`default-src 'self'; img-src 'self' blob: data:; media-src 'self' blob:; style-src 'self' 'unsafe-inline'; connect-src 'self'; worker-src 'self'; frame-ancestors 'none'; base-uri 'none'; form-action 'none'`.

`Host` tem de ser o de uma origem permitida, senão 421. `POST` e upgrades exigem `Origin`
permitido, senão 403. Cabeçalho de no máximo 16 KiB, corpo de no máximo 4 KiB.

| Rota | Resposta |
| --- | --- |
| `GET /…` | Arquivo de `webDir`. Caminho desconhecido sem extensão devolve `index.html`; com extensão, 404. Nunca sai de `webDir` (nem por symlink ou `..`). |
| `POST /web/v1/pair` `{"name":"iPhone","model":"iPhone"}` | Só com a janela aberta: `200 {"code":"482 913","expires":ms}` e cookie `__Host-ii-pair`. Fora dela: `409 {"err":"not_pairing"}`. Um pedido novo do mesmo navegador substitui o anterior; no máximo 4 pendentes (`429 {"err":"busy"}`). |
| `GET /web/v1/pair` | Espera até 25 s: `{"state":"pending"\|"approved"\|"refused"\|"expired"}`. `approved` troca o cookie provisório pelo `__Host-ii-web`. |
| `GET /web/v1/session` | `200 {"id","name","host"}` com sessão válida, senão `401 {"err":"no_session"}`. |
| `POST /web/v1/logout` | Revoga, fecha os sockets e expira o cookie. `204`. |
| `GET /web/v1/events` | Upgrade para WebSocket. Sem sessão válida, 401 antes do upgrade. |

Cookies: `Secure; HttpOnly; SameSite=Strict; Path=/`, sem `Domain`; `__Host-ii-web` com
`Max-Age=34560000`. O valor é `<id>.<64 hex>`; no disco fica só o SHA-256 do segredo.

`webpeers.json` (0600, em state-dir): `[{id,name,model,tokenHash,pairedAt,lastSeen}]`, `id`
sem o prefixo `web:`.

## WebSocket `/web/v1/events`

Quadros iguais aos do `iilink/1`: JSON em texto, arquivos como cabeçalho `file` mais quadros
binários. Não há `auth`: a sessão já foi verificada no upgrade. Várias abas do mesmo aparelho:
a mais nova fecha a anterior com o código 4001 (`replaced`); revogar fecha com 4003 (`revoked`).

Do aparelho para o PC, o helper só aceita (o resto é descartado em silêncio):

| `t` | Restrição |
| --- | --- |
| `cmd` | `a` em: `lock lockAod oledSaver mediaMode scratchpad workspace mode preset volume mute default eePreset eeBypass brightness night nightTemp power unlock pcMedia pcLyrics pcQueue deck focus live voice clip clipPull clipCopyPc share` |
| `ping` | |
| `sub` / `unsub` | `what` em: `perf display focus voice clipHistory` |
| `get` | `what` em: `apps appIcons timers clipHistory clipThumbs` |
| `icons` | respondido pelo helper |
| `pad`, `kbd` | com a chave de touchpad ligada |
| `present`, `draw`, `screen`, `camera`, `mic` | |
| `file` | `purpose` em: `share clip wallpaper` |
| `caps` | |

`deck` entra com o catálogo já existente, que só contém ids; nada ali é comando livre.
`hello.caps` é a lista do shell menos o que o iOS não pode fazer: `calls notifs notifFilter
phoneData dnd media files gallery usage vitals wallSave pcLink wakeRelay shots mirrorRadio
unlockBio screenUdp fileLane`; `unlock` só com `iiTools.web.unlock`. `hello` para a web não leva
`wake`, `routes` nem `pcLinks`.

Tópico novo, só para a web, porque o Safari não tem Material You:
`{"t":"theme","dark":bool,"colors":{"primary":"#rrggbb",…}}`. As chaves são os papéis do M3 em
camelCase: `primary onPrimary primaryContainer onPrimaryContainer secondary onSecondary
secondaryContainer onSecondaryContainer tertiary onTertiary tertiaryContainer
onTertiaryContainer error onError errorContainer onErrorContainer surface onSurface
onSurfaceVariant surfaceContainerLowest surfaceContainerLow surfaceContainer
surfaceContainerHigh surfaceContainerHighest outline outlineVariant`. Enviado depois do
`hello` e a cada mudança.

## Helper ↔ shell (NDJSON)

| Shell → helper | |
| --- | --- |
| `{"op":"web","a":"start","port":47211,"dir":"<webDir>","origins":["https://…"]}` | Sobe o listener, ou aplica a mudança. |
| `{"op":"web","a":"stop"}` | Fecha o listener e os sockets web. |
| `{"op":"web","a":"pair"}` / `{"op":"web","a":"pairCancel"}` | Janela de 5 minutos. |
| `{"op":"web","a":"approve"\|"refuse","req":"<id>"}` | |
| `{"op":"web","a":"revoke","id":"web:<id>"}` | |
| `{"op":"send","dev":"web:<id>"\|"web:*","m":{…}}`, `{"op":"sendFile","dev":"web:<id>",…}` | `"*"` continua significando só os celulares. |

| Helper → shell | |
| --- | --- |
| `{"ev":"web","state":"up","port":N}` / `{"ev":"web","state":"down"}` / `{"ev":"web","state":"error","msg"}` | |
| `{"ev":"webPeers","list":[{id,name,model,pairedAt,lastSeen}]}` | No início e a cada mudança; `id` com o prefixo `web:`. |
| `{"ev":"webPairing","expires":ms}` / `{"ev":"webPairingEnd","reason":"cancel"\|"timeout"\|"paired"}` | |
| `{"ev":"webRequest","req","name","model","code"}` / `{"ev":"webRequestGone","req"}` | |
| `{"ev":"webConnected","dev":"web:<id>","name","model"}` / `{"ev":"webDisconnected","dev"}` | |
| `{"ev":"msg","dev":"web:<id>","m":{…}}`, `fileStart`, `file`… | Os eventos de sempre, com o id prefixado. |

O pareamento web e o do Android são independentes. O processo do helper fica de pé enquanto
houver um celular, um PC ligado, um aparelho web autorizado ou uma janela aberta.

## O que a implementação decidiu depois (2026-12-23)

- **Aprovação repetível.** Em `approved`, `__Host-ii-pair` é renovado por 120 s em vez de apagado:
  a tela do iPhone apaga durante a espera e a resposta se perde. A mesma resposta vale até o
  primeiro uso da sessão ou por 60 s; depois disso, um aparelho que nunca usou a sessão é revogado.
- **`GET /web/v1/session`** devolve o `id` já com o prefixo `web:`.
- **Desbloqueio:** 5 senhas erradas vindas da web bloqueiam novas tentativas por 60 s (`busy`).
- **`screen`, `camera` e `mic`** passam no helper, mas o shell ainda os recusa e tira as caps do
  `hello`, até a fase dos sockets de vídeo e áudio.
- **O helper sobe por causa da web** só com `iiTools.web.enable` ligado.
- **O shell não reenvia os tópicos ao desbloquear** (só `state`): o cliente esconde o conteúdo
  com o PC bloqueado, mas não o apaga.
- **Settings roda em outro processo.** Só o shell cuida do helper e do Tailscale; o Settings lê
  `webstatus.json` e pede ações por IPC (`iiLink web*`).

## Fase 3: tela, webcam e microfone

As mensagens de controle (`screen`, `camera`, `mic`) são as do `PROTOCOL.md`, pelo
`/web/v1/events`. A mídia vai por um segundo WebSocket, como no Wi-Fi do Android:

| Rota | Igual a |
| --- | --- |
| `GET /web/v1/screen` | `/iilink/1/screen` |
| `GET /web/v1/camera` | `/iilink/1/camera` |
| `GET /web/v1/mic` | `/iilink/1/mic` |

- **Entrada.** As mesmas checagens do `/web/v1/events` (`Host` 421, `Origin` 403, sessão 401)
  antes do upgrade. Depois, a primeira mensagem é o `hello` com o token de uso único, em até 5 s.
  O token só vale para o aparelho dono da sessão (`web:<id>` do cookie igual ao `dev` do slot).
  Um celular Android não entra num slot web, nem o contrário.
- **Fim.** Revogar, sair (`logout`) e `{"op":"web","a":"stop"}` fecham também esses sockets.
  Eles não contam como o socket principal e não o substituem.
- **Sem UDP e sem HEVC** na web: `udp` e `udpAudio` no `hello` são ignorados.
- **Controle de fluxo da tela.** O TCP do helper termina no Tailscale, então
  `TCP_NOTSENT_LOWAT` não enxerga a rede. O cliente manda `{"t":"got","bytes":N}` com o total de
  bytes binários recebidos nesta conexão, no máximo a cada 50 ms. O helper para de enviar vídeo
  enquanto `enviado - recebido` passa de `bitrate/8 × 0,3 s` (entre 128 KiB e 4 MiB); um quadro
  sempre pode sair com a janela vazia, e o áudio não espera. A fila e a adaptação de bitrate de
  sempre fazem o resto. Janela cheia por 5 s sem `got` novo: conexão perdida (10 s para voltar).
- **Shell.** Para `web:<id>` o transporte é sempre `wifi` (nunca adb), e as chaves são as mesmas
  do celular (`iiTools.screen.*`, `iiTools.camera.enable`, `iiTools.mic.enable`). Uma sessão de
  outro aparelho em andamento responde `busy`. O aparelho web que cai do `/web/v1/events` tem a
  mesma tolerância que um celular; revogado, a sessão acaba na hora.
- **Cliente.** Vídeo por WebCodecs (`VideoDecoder`, H.264 Annex-B), câmera por `VideoEncoder`
  (Annex-B), microfone por `AudioWorklet`. O que o navegador não tiver aparece desligado, com o motivo.
