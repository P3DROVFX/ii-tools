using System.ComponentModel;
using System.Text.Json.Serialization;
using Microsoft.UI.Xaml;
using static IiTools.Strings;

namespace IiTools
{
    // The host owns all persistent state. These types only describe its stdio messages.
    internal sealed record Request(string Action, string Id = null, string Key = null,
        string Source = null, string Command = null, string Feature = null, bool? On = null);

    [JsonSourceGenerationOptions(PropertyNamingPolicy = JsonKnownNamingPolicy.CamelCase,
        DefaultIgnoreCondition = JsonIgnoreCondition.WhenWritingNull, IgnoreReadOnlyProperties = true)]
    [JsonSerializable(typeof(Snapshot))]
    [JsonSerializable(typeof(Request))]
    internal partial class Wire : JsonSerializerContext { }

    public sealed class Snapshot
    {
        public string Error { get; set; }
        public bool Activate { get; set; }
        public string Name { get; set; }
        public string Version { get; set; }
        public string Fingerprint { get; set; }
        public int Port { get; set; }
        public bool Startup { get; set; }
        public bool CheckUpdates { get; set; }
        public string Update { get; set; }
        public Pairing Pairing { get; set; }
        public Feature[] Features { get; set; }
        public Phone[] Devices { get; set; }
    }

    public sealed class Pairing
    {
        public long Expires { get; set; }
        public int Side { get; set; }
        public string Bits { get; set; }
        public string Uri { get; set; }
    }

    public sealed class Feature : INotifyPropertyChanged
    {
        public string Key { get; set; }
        public string Label { get; set; }
        private bool on;
        public event PropertyChangedEventHandler PropertyChanged;
        public bool On
        {
            get => on;
            set
            {
                if (on == value) return;
                on = value;
                PropertyChanged?.Invoke(this, new(nameof(On)));
            }
        }
        public string Icon => Key switch
        {
            "notifications" => "\uE7F4",
            "clipboard" => "\uE77F",
            "sharing" => "\uE8B7",
            "phone" => "\uE8EA",
            "audio" => "\uE767",
            "remote" => "\uE962",
            "mirror" => "\uE7F8",
            "power" => "\uE7E8",
            _ => "\uE713"
        };
        public string Detail => Key switch
        {
            "notifications" => T("Show notifications and live updates. Dismiss notifications on both devices.",
                "Mostre notificações e atividades ao vivo. Dispense as notificações nos dois dispositivos."),
            "clipboard" => T("Share copied text and recent clipboard entries.", "Compartilhe textos copiados e o histórico recente da área de transferência."),
            "sharing" => T("Save files to Downloads, open web links and set your wallpaper.",
                "Salve arquivos em Downloads, abra links e altere o papel de parede."),
            "phone" => T("See battery and network status. Control music playing on your phone.",
                "Veja a bateria e a rede. Controle a música que toca no celular."),
            "audio" => T("Let your phone change PC volume and control playback.",
                "Controle o volume do PC e a reprodução de mídia pelo celular."),
            "remote" => T("Use your phone as a mouse, keyboard or presenter, and lock this PC.",
                "Use o celular como mouse, teclado ou apresentador e bloqueie este PC."),
            "mirror" => T("Show your primary display on your phone. Touch input uses Remote control.",
                "Mostre a tela principal no celular. O toque usa a opção Controle remoto."),
            "power" => T("Allow shutdown, restart and Wake-on-LAN requests.",
                "Permita desligar, reiniciar e acordar computadores pela rede."),
            _ => ""
        };
    }

    public sealed class Phone
    {
        public string Id { get; set; }
        public string Name { get; set; }
        public string Model { get; set; }
        public bool Connected { get; set; }
        public bool Mirroring { get; set; }
        public long LastSeen { get; set; }
        public Status Status { get; set; }
        public Player Player { get; set; }
        public Notice[] Notifications { get; set; }
        public Notice[] Live { get; set; }
        [JsonIgnore] public bool Selected { get; set; }

        public string Connection => Connected ? Online : Offline;
        public string ModelCaption => string.IsNullOrWhiteSpace(Model) || Model == Name ? "" : Model;
        public string Caption => string.Join("  ·  ", new[] { Name == Model ? null : Model, Connection }
            .Where(s => !string.IsNullOrWhiteSpace(s)));
        public string Details => Connected ? Status?.Summary :
            $"{Strings.LastSeen}  {DateTimeOffset.FromUnixTimeMilliseconds(LastSeen).LocalDateTime:g}";
        public Visibility OnlineVisibility => Connected ? Visibility.Visible : Visibility.Collapsed;
        public Visibility SelectedVisibility => Selected ? Visibility.Visible : Visibility.Collapsed;
        public Visibility SelectButtonVisibility => Selected ? Visibility.Collapsed : Visibility.Visible;
    }

    public sealed class Status
    {
        public int? Battery { get; set; }
        public bool? Charging { get; set; }
        public string Network { get; set; }
        public string BatteryGlyph
        {
            get
            {
                int step = Math.Clamp((Battery ?? 0) / 10, 0, 10);
                return char.ConvertFromUtf32((Charging == true ? 0xE85B : 0xE850) + step);
            }
        }
        public string BatterySummary => Battery.HasValue
            ? (Charging == true ? $"{Battery}% · {Strings.Charging}" : $"{Battery}%")
            : "";
        public string NetworkGlyph => Network switch
        {
            "wifi" => "\uE701",
            "cellular" => "\uEC3B",
            "ethernet" => "\uE839",
            _ => "\uE701"
        };
        public string NetworkLabel => Network switch
        {
            "wifi" => "Wi-Fi", "cellular" => Mobile, "ethernet" => "Ethernet", _ => null
        };
        public string Summary => string.Join("  ·  ", new[] {
            Battery.HasValue ? $"{Battery}%" : null, Charging == true ? Strings.Charging : null,
            NetworkLabel
        }.Where(s => s != null));
    }

    public sealed class Player
    {
        public string App { get; set; }
        public string Source { get; set; }
        public string Title { get; set; }
        public string Artist { get; set; }
        public bool Playing { get; set; }
        public bool CanPlay { get; set; }
        public bool CanPause { get; set; }
        public bool CanNext { get; set; }
        public bool CanPrevious { get; set; }
        public bool CanToggle => Playing ? CanPause : CanPlay;
        public string Action => Playing ? Pause : Play;
        public string Glyph => Playing ? "\uE769" : "\uE768";
        public string Caption => string.IsNullOrWhiteSpace(Artist) ? App : $"{Artist}  ·  {App}";
    }

    public sealed class Notice
    {
        public string Key { get; set; }
        public string App { get; set; }
        public string Title { get; set; }
        public string Text { get; set; }
        public long Time { get; set; }
        public double? Progress { get; set; }
        public double? Max { get; set; }
        [JsonIgnore] public bool CanDismiss { get; set; }
        public Visibility DismissVisibility => Key == null ? Visibility.Collapsed : Visibility.Visible;
        public Visibility ProgressVisibility => Max > 0 ? Visibility.Visible : Visibility.Collapsed;
        public double Percent => Max > 0 ? Math.Clamp((Progress ?? 0) * 100 / Max.Value, 0, 100) : 0;
        public Visibility TitleVisibility => string.IsNullOrWhiteSpace(Title) ? Visibility.Collapsed : Visibility.Visible;
        public Visibility TextVisibility => string.IsNullOrWhiteSpace(Text) || Title == Text ? Visibility.Collapsed : Visibility.Visible;
        public string Timestamp
        {
            get
            {
                if (Time <= 0 || Time > 253402300799999) return "";
                var t = DateTimeOffset.FromUnixTimeMilliseconds(Time).LocalDateTime;
                return t.ToString(t.Date == DateTime.Today ? "t" : "g");
            }
        }
    }
}
