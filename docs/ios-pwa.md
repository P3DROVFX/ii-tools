# ii tools para iPhone e iPad via PWA

**Estado — prévia implementada (Fases 1 a 3 concluídas em 2026-12-23, sem validação em iPhone real; ver [roadmap](../ROADMAP.md#535-ios-e-ipados-via-pwa--xl--prévia-fases-1-a-3-feitas) e [contrato final](ios-pwa-contrato.md)).** A Fase 1 está entregue em `web/` (home, controle remoto, áudio, mídia e desbloqueio por senha opt-in), servida pelo `ii_link` via Tailscale Serve ou com [certificado próprio](ios-pwa-certificado.md). Este último revê a regra abaixo de não pedir a instalação de uma autoridade raiz: a que usamos só vale para o nome do PC, e a chave que a criou é descartada. O texto abaixo preserva a proposta original de desenho, com correções pontuais onde o contrato final decidiu diferente.

O objetivo é permitir que alguém com iPhone ou iPad controle o ii pelo Safari e possa adicionar o aplicativo à Tela de Início. A distribuição será pela web, sem IPA, App Store, conta Apple de desenvolvedor, assinatura anual ou renovação semanal. O projeto continua desenvolvível no Linux. Para publicar a primeira versão, precisamos de alguém com um iPhone real para validar instalação, rede e retomada.

**Primeiro marco:** instalar pelo Safari, parear pelo ícone, mudar de área de trabalho, bloquear a tela do celular, voltar e ver o estado real do PC. O primeiro teste deve resolver a conexão segura antes de investir no restante da interface.

## 1. O que entregar

| Entrega | Escopo e critério de sucesso |
| --- | --- |
| Prova de conceito | Um PC, uma origem HTTPS estável, uma PWA instalável e uma ação reversível. Trocar de área pelo iPhone e ver na PWA uma troca feita pelo teclado do PC. |
| Primeira versão | Parear, revogar, ver conexão e bloqueio, trocar de área, abrir o lançador, controlar mídia e volume e bloquear o PC. Ações frequentes ficam na tela inicial. |
| Segunda versão | Deck com ações autorizadas, indicadores de desempenho sob demanda, touchpad e [teclado de PC](controle-remoto.md#2-teclado-de-pc). Avaliar envio de arquivos escolhidos pelo usuário. |
| Pesquisa separada | Mirror por WebRTC, gestos e latência. Só assumir suporte depois de medir em aparelho real. |

Ficam fora da primeira versão os comandos arbitrários, o espelhamento das notificações de outros apps, o clipboard automático, a conexão permanente em segundo plano e o Extend (o desbloqueio remoto por senha acabou incluído atrás de uma chave própria, desligada por padrão; o desbloqueio biométrico `unlockBio` segue fora). A PWA funciona com o PC acessível e o app em uso. A interface em cache só informa a desconexão quando o PC está fora de alcance.

## 2. Instalar e parear

1. No PC, abrir **Settings → ii tools → Acesso web** e escolher **Parear iPhone ou iPad**. Mostrar o endereço HTTPS, o modo de conexão, o QR e quanto tempo resta para aprovar um dispositivo. Deixar o recurso desligado por padrão.
2. Escanear o QR com a câmera. Ele contém apenas o endereço estável do PC. A página inicial explica o que fazer se o endereço não abrir e oferece o modo de uso pelo navegador.
3. No Safari, usar **Compartilhar → Adicionar à Tela de Início** e, quando disponível, ativar **Abrir como App da Web**. Exibir as instruções só enquanto estiver no navegador. Seguir o [fluxo documentado pela Apple](https://support.apple.com/guide/iphone/iphea86e5236/ios).
4. Abrir o ícone e tocar em **Conectar a este PC**. Mostrar o mesmo código de comparação no celular e no PC. Conferir e aprovar no PC. Se a janela expirou, reabri-la sem reinstalar o app.
5. Nas próximas aberturas, retomar a sessão se ainda for válida. Em **Dispositivos**, o PC mostra o nome, o tipo Web, o último acesso e **Revogar**. No celular, **Esquecer este PC** encerra a sessão e remove os dados locais. Se estiver offline, explicar que a revogação no PC continua disponível.

**Por que instalar primeiro?** O [WebKit documenta a cópia de cookies, mas não dos demais dados locais](https://webkit.org/blog/14787/webkit-features-in-safari-17-2/) ao criar o app. Não depender da transferência de credenciais. Se o usuário pareou no Safari antes de instalar, verificar a sessão ao abrir pelo ícone e pedir nova aprovação apenas se necessário. Testar os dois caminhos e múltiplas instalações. A remoção do ícone não comprova revogação no servidor.

## 3. Resolver HTTPS antes da interface

Hoje o helper Rust `ii_link` atende em TLS na porta 47210 por padrão. O Android confere a impressão digital do certificado autoassinado recebida pelo QR `iilink://pair` e descobre PCs por UDP. Uma página comum não controla essa verificação de certificado no WebSocket nem dispõe dos datagramas UDP do cliente nativo. Usar um endereço HTTPS confiável por PC e servir os arquivos e o WSS na mesma origem. Manter a identidade, a porta e o pareamento Android intactos.

| Caminho | Requisitos | Decisão proposta |
| --- | --- | --- |
| Tailscale Serve | PC e iPhone na mesma rede Tailscale, HTTPS habilitado, permissões de rede e nome DNS estável | Primeiro piloto para quem já usa Tailscale. Encaminhar apenas o serviço web local. Não ativar Funnel nem expor o PC publicamente. |
| LAN própria | Nome de domínio estável resolvendo para o PC na LAN, certificado confiável e renovação configurada, proxy HTTPS com suporte a WebSocket | Validar em paralelo como caminho sem Tailscale. Um domínio próprio pode ter custo. Documentar DNS local, renovação e troca de IP. |
| LAN apenas com IP e certificado atual | O Safari não conhece a identidade fixada pelo Android | Não anunciar instalação simples nessa configuração. Não orientar a ignorar alertas TLS ou instalar uma autoridade raiz como requisito padrão. |

O piloto via Tailscale exige o cliente Tailscale no iPhone. O nome do host pode aparecer nos registros públicos de transparência de certificados. Avisar antes da configuração e não sobrescrever serviços preexistentes. Ver [Tailscale Serve](https://tailscale.com/docs/reference/tailscale-cli/serve) e [HTTPS e privacidade dos nomes](https://tailscale.com/docs/how-to/set-up-https-certificates).

**Decisão de lançamento.** Se apenas o primeiro caminho passar, publicar como prévia para Tailscale. A experiência de escanear e usar em qualquer Wi-Fi continua pendente. Não prometer custo zero de infraestrutura para todas as redes. Se o domínio, a porta ou o protocolo mudar, orientar o usuário a abrir a nova origem e parear novamente.

## 4. Arquitetura proposta

```text
Safari ou PWA na Tela de Início
    │ HTTPS para arquivos e sessão, WSS para eventos
    ▼
Proxy HTTPS privado do PC
    │ loopback, porta dedicada
    ▼
ii_link em Rust
    ├── rotas web, autorização e tradução de mensagens
    └── conexão Android atual preservada
    │ canal interno já usado pelo shell
    ▼
IiLinkService.qml → serviços do shell
```

- **Repositório ii-tools.** Criar `web/` com TypeScript, HTML e CSS, build estático, manifesto, ícones locais, service worker, traduções pt-BR e inglês e testes. Começar sem servidor Node em produção. Compartilhar contratos e casos de teste com Android. A UI Compose e o cliente OkHttp continuam específicos do Android.
- **Repositório ii-vynx, branch dev.** Integrar os arquivos versionados no pacote do helper em `scripts/iiLink/ii_link_src/`. Criar uma entrada web restrita a loopback, separada do protocolo nativo. Administrar permissões em `services/IiLinkService.qml` e configuração em `modules/settings/configs/IiToolsConfig.qml`, sob `Config.options.iiTools.*`.
- **Ciclo de vida.** Abrir a entrada web só com acesso habilitado e pareamento em curso ou dispositivo web autorizado. Encerrar ao revogar o último dispositivo se não houver pareamento. Preservar conexões Android. O proxy não deve permitir acesso indireto à porta nativa. Sem polling, processo por comando ou serviço extra do projeto em repouso.
- **Entrega.** Publicar o pacote web junto da versão compatível do helper, com hash dos arquivos e versão do protocolo. Sem CDN, analytics ou servidor central do projeto. Documentar a atualização e a reversão no README, em `scripts/iiLink/PROTOCOL.md` e em `DOC.md` quando o recurso existir.

### Contrato mínimo e segurança

| Rota proposta | Comportamento |
| --- | --- |
| `GET /` | Página instalável, sem nomes de janelas, ações ou dados privados antes da autenticação. |
| `POST /web/v1/pair` | Durante janela explícita de até cinco minutos, criar pedido temporário associado ao navegador. Exigir aprovação no PC e invalidar após uso, recusa ou expiração. |
| `GET /web/v1/session` | Consultar a sessão na abertura ou retomada. A confirmação inicial pode usar uma única requisição pendente até o PC responder. |
| `WSS /web/v1/events` | Após autenticação, receber estado inicial, alterações e respostas aos comandos permitidos. |
| `POST /web/v1/logout` | Revogar no servidor, fechar sockets e expirar o cookie. |

Emitir no momento da aprovação um identificador aleatório de sessão em cookie de origem exclusiva, com Secure, HttpOnly, SameSite=Strict e sem Domain. Armazenar só seu hash no PC, com validade e revogação individual. Separar o identificador provisório do definitivo. Nunca enviar ao JavaScript o token Android. Nunca gravar credenciais em URL, QR, logs, localStorage ou cache.

Validar Host e Origin exatos, proteger operações HTTP contra CSRF, limitar tentativas, tamanho e frequência de mensagens e aplicar política de conteúdo restrita à própria origem. Tratar títulos e metadados do PC como texto. Recusar sessões vencidas ou revogadas também em sockets abertos. Revisar com o [guia de segurança de WebSocket da OWASP](https://cheatsheetseries.owasp.org/cheatsheets/WebSocket_Security_Cheat_Sheet.html).

Reusar a semântica de `hello`, `caps`, `state`, `workspaces`, `audio`, `pcMedia` e `cmd/ok/err` do ii link. Filtrar campos e ações no servidor por dispositivo, capacidade e estado de bloqueio. Nunca repassar JSON arbitrário ao shell. Ao bloquear o PC, limpar conteúdo sensível e recusar comandos de controle. No contrato final, `unlock` (por senha) é opcional e protegido por chave própria (`iiTools.web.unlock`, desligada por padrão); `unlockBio`, execução livre e entradas genéricas de Deck nunca são expostos. Restringir também os dados enviados pelo PC, inclusive quando houver um Android conectado ao mesmo tempo.

## 5. Interface e comportamento no iOS

- **Início.** Nome do PC e conexão no topo, ação de bloquear identificada, áreas em uma fileira, mídia e volume ao alcance do polegar. Manter a hierarquia visual do Android com Google Sans Flex e símbolos locais. Adaptar cores ao tema claro ou escuro, respeitar áreas seguras, texto ampliado, VoiceOver e movimento reduzido.
- **Instalação.** Manifesto com id e start_url estáveis, display standalone, ícones e apple-touch-icon. Testar em retrato, paisagem e Split View do iPad. Não depender de um prompt automático de instalação.
- **Conexão.** Enquanto visível, manter um socket e assinar só os tópicos necessários. Ao ocultar, suspender tentativas e liberar entradas pressionadas. No retorno por pageshow ou visibilitychange, validar a sessão, pedir estado completo e então habilitar ações. Tratar eventos duplicados sem abrir dois sockets. Em queda, oferecer Tentar novamente com espera progressiva limitada.
- **Ações.** Atualizar o volume localmente durante o arraste, limitar envios e confirmar o último valor com o PC. Para uma ação única, associar resposta ao ID. Se a conexão cair, consultar o estado antes de permitir nova tentativa. Nunca enfileirar comandos offline.
- **Cache.** Usar o service worker em [contexto seguro](https://developer.mozilla.org/en-US/docs/Web/Security/Defenses/Secure_Contexts) apenas para arquivos estáticos versionados e tela de desconexão. Respostas privadas usam no-store. Ao detectar incompatibilidade, oferecer atualizar antes de enviar ações. Evitar recarregar durante gestos ou transferências.
- **Mirror futuro.** Comparar WebRTC com o transporte de vídeo atual, medir latência, qualidade, consumo e disponibilidade de codecs no Safari. Avaliar o custo de sinalização e conectividade sem relay público. Testar conflitos de gestos do sistema e oferecer botões equivalentes. Não condicionar a primeira versão ao streaming.

## 6. Validação e lançamento

| Etapa | O que precisa passar |
| --- | --- |
| Linux e CI, em cada alteração | Build estático reproduzível, testes do contrato com PC simulado, estados offline e bloqueado, comandos recusados e reconexão sem duplicação. Rodar em Chromium e WebKit com Playwright. |
| Rede real | Abrir HTTPS sem avisos, instalar, parear pelo ícone, controlar o PC e revogar. Repetir por caminho de rede suportado. Validar DNS indisponível, certificado vencido e serviço web desligado. |
| iPhone real, antes da prévia | Testar Safari e Tela de Início, permissão de rede quando solicitada, bloqueio do aparelho, alternância de apps, suspensão do PC, Wi-Fi interrompido, dados apagados e atualização da PWA. Registrar versão do iOS e modelo. |
| iPad real, antes de declarar suporte | Confirmar layouts, rotação, multitarefa, toque e teclado externo. Definir a versão mínima de cada sistema a partir dos testes. |
| Segurança e regressão | Origem inesperada, pedido expirado, autorização removida e mensagens fora da lista são recusados. Revogar encerra sockets de imediato. Android segue pareando e controlando o PC. |
| Desempenho | Comparar o shell com a opção desligada, ligada sem pares e com a PWA visível. Seguir os [orçamentos do projeto](../ROADMAP.md). Verificar ausência de polling, processos por gesto e tráfego de tópicos ocultos. |

O WebKit do Playwright ajuda no desenvolvimento em Linux. A validação do Safari instalado, do teclado e da suspensão exige o aparelho. Se o mantenedor não tiver iPhone, publicar instruções de teste e coletar resultados de colaboradores, sem solicitar cookies, códigos de pareamento ou dados pessoais.
