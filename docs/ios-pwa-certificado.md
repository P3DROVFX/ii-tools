# Certificado próprio (`iiTools.web.mode = "local"`)

O app web sem Tailscale: o PC cria seu próprio certificado e responde por
`https://<nome>.local:47211` na rede de casa. Completa o
[contrato do acesso web](ios-pwa-contrato.md); rotas, cookies, pareamento e mensagens de
`/web/v1` não mudam. Só muda **quem entrega o HTTPS**.

| | `local` (padrão) | `tailscale` |
| --- | --- | --- |
| Requisito no iPhone | instalar um perfil, uma vez | app Tailscale, mesma conta |
| Requisito no PC | nenhum | Tailscale + HTTPS Certificates |
| Alcance | mesma rede | qualquer lugar |
| Endereço | `https://<nome>.local:47211` | `https://<host>.<tailnet>.ts.net` |

Um modo por vez. A sessão pertence ao endereço: trocar de modo ou de nome pede novo pareamento.

## Segurança: o que é fixo

Quem instala uma autoridade no iPhone confia nela para tudo que ela puder assinar. Por isso:

1. **Raiz**: P-256, CN `ii tools (<nome>)`, 10 anos, `pathlen:1`. Assina a intermediária uma vez;
   **a chave dela nunca vai para o disco nem para log** e é descartada na hora.
2. **Intermediária**: P-256, 10 anos, `pathlen:0`, chave em 0600. É ela que renova o certificado
   do servidor, sem o iPhone reinstalar nada.
3. As duas têm **Name Constraints críticas**: permitido só `DNS:<nome>.local`; excluídos
   `IP 0.0.0.0/0` e `IP ::/0`. Uma chave roubada não serve para nenhum outro site.
   A restrição na intermediária é a que vale mesmo onde a da raiz é ignorada.
4. **Folha**: P-256, SAN só `DNS:<nome>.local`, `serverAuth`, `digitalSignature`, 397 dias
   (a Apple recusa acima de 825). Renovada quando faltarem menos de 60 dias. O servidor manda
   folha + intermediária.
5. `keyUsage`: `keyCertSign` nas autoridades, `digitalSignature` na folha. `notBefore` = um dia antes.
6. A porta 47212 é HTTP e só entrega o que é público (nome, endereço, raiz). Ela existe **só com a
   janela de pareamento aberta**. Como alguém na rede poderia trocar o perfil no caminho, a
   impressão SHA-256 da raiz aparece **só na tela do PC**, e o guia manda comparar com a do iPhone
   antes de instalar. A página não a mostra: quem trocasse o perfil trocaria a página também.
7. A identidade do Android (`cert.der`, `key.der`, porta 47210) não é tocada.

Arquivos: `<state-dir>/webtls/<nome>/{root.der,inter.der,inter.key,leaf.der,leaf.key,leaf.expires}`, pasta 0700,
arquivos 0600. Uma pasta por nome: voltar a um nome antigo não exige reinstalar o perfil. Criar é
tudo ou nada: monta em `<nome>.tmp` e renomeia. A cadeia é verificada a cada carga, com as
restrições de nome. Folha ruim é refeita na hora; raiz ou intermediária ruim é **erro**
(`certBroken`), nunca recriada em silêncio, porque isso quebraria os iPhones já instalados.

## Nome

`^[a-z0-9]([a-z0-9-]{0,30}[a-z0-9])?$`. O shell aceita texto livre e o converte ("PC do Pedro" →
`pc-do-pedro`: sem acentos, o resto vira `-`); o helper valida de novo e recusa o que não bater.

## Rede

- **HTTPS** em `0.0.0.0:47211`. TLS com 10 s de limite; conexões sem sessão têm limite próprio
  (48 no total, 16 por IP) para não esgotar as dos aparelhos pareados. No modo `tailscale` o
  listener continua só em `127.0.0.1`, em HTTP, como hoje.
- **HTTP da instalação** em `0.0.0.0:47212`, só com a janela aberta e só em modo `local`.
- **mDNS** embutido no helper (UDP 5353), sem depender do Avahi: responde `A` por `<nome>.local`
  com o endereço da interface em que a pergunta chegou; `NSEC` diz que não há `AAAA`. Convive com
  Avahi, systemd-resolved e outros na mesma porta (`SO_REUSEADDR` + `SO_REUSEPORT`). Um socket por
  interface, `IP_MULTICAST_ALL=0`, TTL 255. Ignora loopback, ponto a ponto (Tailscale, VPN) e
  pontes de contêiner. Mudança de rede chega por `rtnetlink`, sem consulta periódica.
- **Nome em uso**: antes de anunciar, pergunta 3 vezes (250 ms). Se **outro** endereço (que não é
  deste PC) responder: `webName taken`, e não anuncia. Ao parar, manda o adeus (TTL 0).

## Helper ↔ shell

| Shell → helper | |
| --- | --- |
| `{"op":"web","a":"start","mode":"local","name":"pedro-pc","port":47211,"setupPort":47212,"dir":"<webDir>"}` | Sem `mode`: o de hoje (`origins` obrigatório). |
| `{"op":"web","a":"certReset","name":"pedro-pc"}` | Apaga o conjunto daquele nome e cria outro. |

`pair` em modo `local` abre a janela por **15 min** (instalar o perfil leva tempo) e a porta 47212;
as duas fecham juntas.

| Helper → shell | |
| --- | --- |
| `{"ev":"web","state":"up","port":47211,"mode":"local","origin":"https://pedro-pc.local:47211","fingerprint":"<64 hex da raiz>","certExpires":ms}` | |
| `{"ev":"web","state":"error","code":"badName"\|"certBroken"\|"cert"\|"port","msg":"…"}` | |
| `{"ev":"webSetup","urls":["http://192.168.1.17:47212/"]}` / `{"ev":"webSetup","urls":[]}` | Aberta / fechada. A interface da rota padrão vem primeiro. Com `err`, a porta não abriu; quem já tem o certificado ainda pareia. |
| `{"ev":"webName","state":"ok"}` / `{"ev":"webName","state":"taken","by":"192.168.1.9"}` / `{"ev":"webName","state":"off","msg":"…"}` | `off`: mDNS não subiu; o resto funciona. |

## Servidor da instalação (47212)

`Host` tem de ser um IP literal ou `<nome>.local`, senão 421. Só `GET`/`HEAD`, sem cookies, sem
acesso a nada de `/web/v1`.

| Rota | |
| --- | --- |
| `/`, `/setup.js`, `/setup.css` | De `<webDir>/setup/{index.html,setup.js,setup.css}`. |
| `/fonts/*`, `/icons/*` | De `webDir`. |
| `/info.json` | `{"name","host":"pedro-pc.local","url":"https://pedro-pc.local:47211/","expires":ms}` |
| `/ca.mobileconfig` | `application/x-apple-aspen-config`. Um payload `com.apple.security.root`; UUIDs derivados da impressão (reinstalar substitui, não duplica). |
| `/ca.crt` | A raiz em DER, `application/x-x509-ca-cert`. Para outros sistemas. |

CSP da página: `default-src 'self'; img-src 'self' https://<nome>.local:47211; style-src 'self'; script-src 'self'; frame-ancestors 'none'; base-uri 'none'; form-action 'none'`.

A página sabe que o certificado foi aceito carregando `https://<nome>.local:47211/icons/…` numa
imagem: se carrega, nome, rede e confiança estão certos, e ela mostra **Abrir ii tools**. Testa ao
voltar para a aba e por botão, nunca em ciclo.

## Shell

`iiTools.web`: `mode: "local"`, `name: ""`, `setupPort: 47212`. Sem nome, nada sobe
(`needsName`). `problem` ganha `nameTaken`, `nameOff`, `certBroken`, `portBusy`, `setupPort`. Em
modo `local`, nenhum comando `tailscale` roda, só a retirada do proxy que o outro modo deixou.
O snapshot do Settings ganha `fingerprint`, `setupUrls` e `nameTakenBy`; IPC novo: `webCertReset`.

## Limites conhecidos

- Só na mesma rede. Redes de convidados e as que isolam aparelhos bloqueiam mDNS ou o acesso.
- O Modo de Bloqueio do iPhone impede instalar perfis; aparelhos gerenciados podem impedir também.
- Name Constraints: a Apple declarou suporte desde o iOS 9, mas falta confirmar num iPhone real.

## Ajustes depois do primeiro iPhone real (2026-12-23)

Um iPhone instalou o certificado, abriu o app pelo nome `.local` e pareou. O que mudou:

- **Settings:** um botão e três passos (escanear, seguir a página, aprovar), em vez de chave, QR code
  e botão de parear lado a lado. O helper avisa o passo do aparelho com `webStep`.
- **Guia por sistema:** iPhone e iPad (perfil), Android (Chrome, certificado CA) e computador
  (`.crt` importado no navegador). O texto de um sistema é a chave com o sufixo `_android` ou `_desktop`.
- **Wallpaper:** ia só para o celular Android; agora vai também para cada aparelho web.
- **Aprovação no PC mantida:** o guia abre por HTTP, então um segredo no QR code poderia ser lido por
  quem alterasse a página na rede.
