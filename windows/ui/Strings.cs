using System.Globalization;

namespace IiTools
{
    public static class Strings
    {
        private static readonly bool Portuguese = CultureInfo.CurrentUICulture.TwoLetterISOLanguageName == "pt";
        public static string T(string en, string pt) => Portuguese ? pt : en;

        public static string Home => T("Home", "Início");
        public static string Notifications => T("Notifications", "Notificações");
        public static string Devices => T("Devices", "Dispositivos");
        public static string Settings => T("Settings", "Configurações");
        public static string ThisPc => T("This PC", "Este PC");
        public static string Connecting => T("Opening ii tools…", "Abrindo o ii tools…");
        public static string Phone => T("Your phone", "Seu celular");
        public static string NoPhone => T("No phone paired", "Nenhum celular pareado");
        public static string Welcome => T("Connect your phone", "Conecte seu celular");
        public static string Intro => T("Get notifications on your PC, share files and control Windows from your Android phone.",
            "Receba notificações no PC, envie arquivos e controle o Windows pelo celular Android.");
        public static string Pair => T("Pair a phone", "Parear celular");
        public static string PairAnother => T("Add a phone", "Adicionar celular");
        public static string PairSubtitle => T("On your Android phone", "No celular Android");
        public static string NetworkStep => T("Connect to the same network as this PC.", "Conecte-se à mesma rede deste PC.");
        public static string AppStep => T("Open ii tools and tap Scan QR code.", "Abra o ii tools e toque em Escanear QR code.");
        public static string ScanStep => T("Point the camera at the code in this window.", "Aponte a câmera para o código nesta janela.");
        public static string PairHelp => T("If Windows asks for network access, allow it on your private network.",
            "Se o Windows pedir acesso à rede, permita o acesso na sua rede privada.");
        public static string QrLabel => T("One-time pairing code", "Código de pareamento de uso único");
        public static string CopyLink => T("Copy pairing link", "Copiar link de pareamento");
        public static string LinkCopied => T("Link copied. Only share it with the phone you want to pair.",
            "Link copiado. Compartilhe apenas com o celular que deseja parear.");
        public static string NewCode => T("New code", "Novo código");
        public static string Expired => T("This code expired. Generate a new one to pair.", "O código expirou. Gere um novo para parear.");
        public static string Expires => T("Expires in {0}", "Expira em {0}");
        public static string Cancel => T("Cancel", "Cancelar");
        public static string Online => T("Connected", "Conectado");
        public static string Offline => T("Disconnected", "Desconectado");
        public static string OfflineHelp => T("Open ii tools on the phone to reconnect. Both devices need to be on the same network.",
            "Abra o ii tools no celular para reconectar. Os dois dispositivos precisam estar na mesma rede.");
        public static string Charging => T("Charging", "Carregando");
        public static string Mobile => T("Mobile data", "Dados móveis");
        public static string LastSeen => T("Last connection", "Última conexão");
        public static string ViewAll => T("View all", "Ver todas");
        public static string Recent => T("Recent notifications", "Notificações recentes");
        public static string Live => T("Live updates", "Atividades ao vivo");
        public static string Empty => T("No notifications", "Nenhuma notificação");
        public static string EmptyHelp => T("Allow notification access for ii tools on your phone to see them here.",
            "Permita que o ii tools acesse as notificações no celular para vê-las aqui.");
        public static string Paused => T("Notifications are off", "As notificações estão desativadas");
        public static string PausedHelp => T("Turn on phone notifications in Settings to receive them here.",
            "Ative as notificações do celular nas Configurações para recebê-las aqui.");
        public static string Dismiss => T("Dismiss on phone", "Dispensar no celular");
        public static string Close => T("Close", "Fechar");
        public static string Previous => T("Previous track", "Faixa anterior");
        public static string Next => T("Next track", "Próxima faixa");
        public static string Play => T("Play", "Reproduzir");
        public static string Pause => T("Pause", "Pausar");
        public static string Mirroring => T("Sharing your primary display", "Compartilhando a tela principal");
        public static string Stop => T("Stop sharing", "Parar de compartilhar");
        public static string Manage => T("Manage devices", "Gerenciar dispositivos");
        public static string Show => T("View phone", "Ver celular");
        public static string Current => T("Active", "Ativo");
        public static string Forget => T("Unpair", "Desparear");
        public static string ConfirmForget => T("Unpair {0}? This phone will lose access to your PC until you pair it again.",
            "Desparear {0}? O celular perderá o acesso ao PC até que você o pareie novamente.");
        public static string SelectHint => T("Choose a phone to see its notifications and media.", "Escolha um celular para ver suas notificações e mídia.");
        public static string Permissions => T("Access for paired phones", "Acesso dos celulares pareados");
        public static string General => T("General", "Geral");
        public static string Startup => T("Start with Windows", "Iniciar com o Windows");
        public static string StartupDetail => T("Run in the notification area when you sign in. Closing the window keeps ii tools connected.",
            "Inicie na bandeja ao entrar no Windows. Fechar a janela mantém o ii tools conectado.");
        public static string CheckUpdates => T("Tell me about new versions", "Avisar sobre novas versões");
        public static string CheckUpdatesDetail => T("Ask GitHub twice a day. Nothing is downloaded by itself.",
            "Consulta o GitHub duas vezes por dia. Nada é baixado sozinho.");
        public static string UpdateReady => T("ii tools {0} is available.", "O ii tools {0} está disponível.");
        public static string OpenUpdate => T("Open download page", "Abrir página de download");
        public static string About => T("About this PC", "Sobre este PC");
        public static string Fingerprint => T("Certificate fingerprint (SHA-256)", "Impressão digital do certificado (SHA-256)");
        public static string Copy => T("Copy", "Copiar");
        public static string CopyFingerprint => T("Copy fingerprint", "Copiar impressão digital");
        public static string Copied => T("Fingerprint copied.", "Impressão digital copiada.");
        public static string CopyFailed => T("Clipboard busy. Try again.", "Área de transferência ocupada. Tente novamente.");
        public static string ReadFailed => T("Could not read the update from ii tools.", "Não foi possível ler a atualização do ii tools.");
        public static string Battery => T("Battery", "Bateria");
        public static string Network => T("Network", "Rede");
        public static string Port => T("Port", "Porta");
        public static string On => T("On", "Ativado");
        public static string Off => T("Off", "Desativado");
        public static string OpenSettings => T("Open Settings", "Abrir Configurações");
        public static string DismissAll => T("Clear all", "Limpar tudo");
        public static string WelcomeNotifsTitle => T("Notifications & live updates", "Notificações e ao vivo");
        public static string WelcomeNotifsBody => T("Read and dismiss phone notifications and track live activities on Windows.",
            "Leia e dispense notificações do celular e acompanhe atividades ao vivo no Windows.");
        public static string WelcomeShareTitle => T("Clipboard & files", "Área de transferência e arquivos");
        public static string WelcomeShareBody => T("Sync copied text, receive files in Downloads and open links from your phone.",
            "Sincronize textos copiados, receba arquivos em Downloads e abra links do celular.");
        public static string WelcomeControlTitle => T("Remote & screen mirror", "Controle remoto e espelhamento");
        public static string WelcomeControlBody => T("Control media, volume, touchpad and stream this display to Android.",
            "Controle mídia, volume, touchpad e espelhe esta tela no Android.");
        public static string PcName => T("PC name", "Nome do PC");
        public static string System => T("System", "Sistema");
    }
}
