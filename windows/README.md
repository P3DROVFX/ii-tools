# ii tools para Windows 10 e 11

Conecte um celular Android ao Windows pelo **ii link**. O aplicativo usa a mesma
conta de usuário do Windows, sem serviço de sistema ou conta externa. O relógio
Wear OS se comunica com o PC por meio do celular.

## Instalação e pareamento

1. Na [página de versões](https://github.com/P3DROVFX/ii-tools/releases), escolha
   o instalador `ii-tools-windows-<versão>-x64-setup.exe` ou o pacote portátil
   `ii-tools-windows-<versão>-x64.zip`. Use Windows 10 (1809 ou mais novo) ou 11 x64 e Android 12 ou superior.
   O pacote portátil precisa da pasta `ui` junto de `ii-tools-windows.exe`.
2. Abra **ii tools** no menu Iniciar ou execute `ii-tools-windows.exe`. Clique em
   **Parear celular**. Se o Windows pedir acesso à rede, permita na rede privada.
   O PC usa a porta `47210` por padrão, TCP para o link e UDP para descoberta.
3. Na mesma rede, abra o app Android e toque em **Escanear QR code**.
   O código vale por cinco minutos e só pode ser usado uma vez. Se preferir,
   clique em **Copiar link de pareamento** e cole o link no app Android.
   Trate esse link como uma senha. Fechar a janela ou sair do pareamento cancela o código.
4. Em **Configurações**, escolha as permissões dos celulares pareados.
   Para receber notificações e dados do celular, permita o acesso também no Android.
   Em **Dispositivos**, selecione um celular ou revogue o acesso com **Desparear**.

Os executáveis Windows ainda não têm assinatura Authenticode. Confira o arquivo
baixado com `Get-FileHash -Algorithm SHA256 .\nome-do-arquivo` e compare com a
linha correspondente de `ii-tools-windows-<versão>-SHA256SUMS.txt` da versão.

## Janela e bandeja

A janela WinUI 3 acompanha o tema claro, escuro ou de alto contraste do Windows,
com fundo Mica (Acrylic no Windows 10) e controles Fluent nativos.
Em **Início** ficam a conexão, a bateria, a rede, o reprodutor de mídia, as
atividades ao vivo e as notificações recentes do celular selecionado.
**Notificações** abre a lista completa recebida. Dispensar um item pelo aplicativo
também o dispensa no celular conectado.

Fechar a janela encerra o processo da interface e mantém o host Rust na bandeja.
Clique no ícone ou abra o programa de novo para voltar. No menu do botão direito
ficam o pareamento, os mesmos oito controles da janela, **Iniciar com o Windows**
e **Sair do ii tools**. A inicialização automática começa com a janela fechada.
O instalador fecha o app para atualizar. No pacote portátil, saia antes pelo menu da
bandeja.

| Controle | O que permite |
| --- | --- |
| Notificações do celular | Avisos nativos, histórico da sessão e atividades ao vivo. |
| Sincronizar área de transferência | Texto e histórico recente do ii tools em memória. |
| Arquivos e links | Receber arquivos em Downloads, abrir links HTTP(S) e definir o papel de parede. |
| Status e mídia do celular | Bateria, rede e controles do reprodutor Android. |
| Áudio e mídia do PC | Volume, mudo, sessões de aplicativos e reprodução do Windows. |
| Controle remoto | Touchpad, teclado, apresentação, bloqueio do PC e entrada no espelhamento. |
| Espelhamento de tela | Transmitir a tela principal para o Android. |
| Controles de energia | Desligar, reiniciar e usar Wake-on-LAN quando disponível. |

Duas vezes por dia, o app pergunta ao GitHub se há versão nova para Windows. Quando
há, mostra uma notificação e um aviso na janela, que abrem a página de download. Nada
é baixado ou instalado sozinho. Para desligar a consulta, use **Configurações**.

As permissões valem para todos os celulares deste PC. Os dados de pareamento e
as preferências ficam em `%LOCALAPPDATA%\ii-tools`. A pasta inclui a chave privada
do link, não a compartilhe. A desinstalação preserva o pareamento. Sem celular
pareado e sem código aberto, o programa não escuta a rede. Com o último celular
desconectado, o host suspende a consulta de mídia e áudio e limpa o histórico de cópias.

## Espelhar o PC no Android

Deixe o PC desbloqueado e o espelhamento habilitado. No Android, abra **Segunda tela**
e toque em **Espelhar**. A tela principal segue pela rede local em H.264, com
limite de 1920 × 1080 ou 1080 × 1920 e 60 fps. O desempenho depende da CPU e da rede.
Em caso de atraso, experimente 30 fps, resolução menor e taxa adaptativa.
Para tocar ou digitar pelo celular, ative também **Controle remoto**.

O codificador OpenH264 está incluído. Para encerrar, saia da visualização no
celular, pare a transmissão em **Início** no PC ou desative o espelhamento na bandeja.
Bloquear o PC ou perder a conexão de controle também interrompe a captura.

Esta versão do Windows transmite somente vídeo. Extensão de tela, USB, HEVC,
áudio do espelhamento e recursos do compositor do shell ii continuam fora do
perfil Windows. O aplicativo web é servido pelo shell Linux.

## Compilar

No Windows 10 ou 11 x64, use o Rust estável para MSVC, Visual Studio Build Tools com
C++ e Windows SDK, .NET SDK 10, PowerShell 7 e NASM no PATH para as otimizações
do OpenH264. A janela WinUI 3 é empacotada de forma autocontida com .NET 10 e
Windows App SDK. Para o instalador, use Inno Setup 6 com o idioma português brasileiro.

```powershell
cd windows
cargo test --locked
./build.ps1 -Installer
./target/package/ii-tools-windows.exe
```

Sem `-Installer` o script gera apenas o ZIP e os checksums. Os artefatos ficam
em `target/dist`. A versão do host, da janela e dos arquivos vem de
`windows/Cargo.toml` e não acompanha a do app Android. O [CI do Windows](../.github/workflows/windows-host.yml)
executa os testes, compila o aplicativo e confere a abertura e o encerramento da
janela pelo pacote portátil. O [fluxo de publicação](../.github/workflows/release.yml)
usa os mesmos arquivos e verifica os checksums antes de publicar junto dos APKs.

Para iniciar na bandeja, use `--background`. Para abrir direto no código, use
`--pair`. Para encerrar a instância ativa, use `--quit`. A primeira instância aceita também `--name`, `--port` e `--state-dir`.
Em Linux, `cargo run --locked -- --pair` abre um QR no terminal com um backend
simulado. Veja o [contrato do host](../docs/windows-host.md) para os detalhes.
