using Microsoft.UI.Composition.SystemBackdrops;
using Microsoft.UI.Windowing;
using Microsoft.UI.Xaml;
using Microsoft.UI.Xaml.Automation;
using Microsoft.UI.Xaml.Controls;
using Microsoft.UI.Xaml.Media;
using Microsoft.UI.Xaml.Media.Imaging;
using System.Runtime.InteropServices;
using System.Runtime.InteropServices.WindowsRuntime;
using System.Text;
using System.Text.Json;
using Windows.ApplicationModel.DataTransfer;
using Windows.Graphics;
using Windows.System;

namespace IiTools;

public sealed record PairStep(string Number, string Instruction);

public sealed partial class MainWindow : Window
{
    private readonly DispatcherTimer expiry = new() { Interval = TimeSpan.FromSeconds(1) };
    private readonly StreamWriter output = new(Console.OpenStandardOutput(), new UTF8Encoding(false)) { AutoFlush = true };
    private Snapshot state;
    private Feature[] features;
    private Phone selected;
    private long codeExpires;
    private bool cancelling;
    private bool applying;
    private bool closing;
    private bool confirming;
    private string hiddenUpdate;

    [DllImport("user32.dll")]
    private static extern uint GetDpiForWindow(IntPtr hwnd);

    public MainWindow()
    {
        InitializeComponent();
        ExtendsContentIntoTitleBar = true;
        SetTitleBar(TopBar);
        if (AppWindowTitleBar.IsCustomizationSupported())
            AppWindow.TitleBar.PreferredHeightOption = TitleBarHeightOption.Tall;
        // Mica needs Windows 11. Windows 10 falls back to Acrylic when supported.
        if (MicaController.IsSupported())
            SystemBackdrop = new MicaBackdrop();
        else if (DesktopAcrylicController.IsSupported())
            SystemBackdrop = new DesktopAcrylicBackdrop();
        AppWindow.SetIcon(Path.Combine(AppContext.BaseDirectory, "ii-tools.ico"));

        var area = DisplayArea.GetFromWindowId(AppWindow.Id, DisplayAreaFallback.Primary).WorkArea;
        var scale = GetDpiForWindow(WinRT.Interop.WindowNative.GetWindowHandle(this)) / 96d;
        int Fit(int size, int available) => Math.Min((int)(size * scale), (int)(available * .94));
        int w = Fit(1040, area.Width), h = Fit(740, area.Height);
        AppWindow.MoveAndResize(new RectInt32(area.X + (area.Width - w) / 2, area.Y + (area.Height - h) / 2, w, h));
        if (AppWindow.Presenter is OverlappedPresenter presenter)
        {
            presenter.PreferredMinimumWidth = Fit(650, area.Width);
            presenter.PreferredMinimumHeight = Fit(480, area.Height);
        }

        Steps.ItemsSource = new PairStep[] { new("1", Strings.NetworkStep), new("2", Strings.AppStep), new("3", Strings.ScanStep) };
        expiry.Tick += (_, _) => Tick();
        Root.KeyDown += (_, e) =>
        {
            if (e.Key == VirtualKey.Escape && state?.Pairing != null)
            {
                CancelPair(null, null);
                e.Handled = true;
            }
        };
        Closed += (_, _) =>
        {
            closing = true;
            expiry.Stop();
        };
    }

    // Only this process loads WinUI. Inherited pipes are synchronous, so keep
    // reads off the UI thread. Closing the host also closes the window.
    public async void ReadHost()
    {
        var queue = DispatcherQueue;
        try
        {
            await Task.Run(() =>
            {
                using var input = new StreamReader(Console.OpenStandardInput(), new UTF8Encoding(false));
                while (input.ReadLine() is { } line)
                {
                    try
                    {
                        var snapshot = JsonSerializer.Deserialize(line, Wire.Default.Snapshot);
                        if (snapshot == null || !queue.TryEnqueue(() => Update(snapshot))) break;
                    }
                    catch (JsonException)
                    {
                        if (!queue.TryEnqueue(() => Feedback(Strings.ReadFailed, InfoBarSeverity.Error))) break;
                    }
                }
            });
        }
        catch (IOException) { }
        if (!closing) Close();
    }

    private void Send(Request request)
    {
        if (closing) return;
        try { output.WriteLine(JsonSerializer.Serialize(request, Wire.Default.Request)); }
        catch (IOException) { Close(); }
    }

    private static Visibility ShowIf(bool visible) => visible ? Visibility.Visible : Visibility.Collapsed;

    private void Update(Snapshot next)
    {
        if (closing) return;
        if (!string.IsNullOrEmpty(next.Error))
        {
            Feedback(next.Error, InfoBarSeverity.Error);
            return;
        }
        var before = state;
        state = next;
        applying = true;
        try
        {
            if (before == null)
            {
                var os = Environment.OSVersion.Version.Build >= 22000 ? "Windows 11" : "Windows 10";
                VersionLabel.Text = $"ii tools  {next.Version}";
                Address.Text = $"{next.Name}  ·  {os}  ·  {Strings.Port} {next.Port}";
                PcNameValue.Text = next.Name;
                PortValue.Text = next.Port.ToString();
                Fingerprint.Text = next.Fingerprint;
                features = next.Features;
                FeatureList.ItemsSource = features;
            }
            StartAtLogin.IsOn = next.Startup;
            UpdateChecks.IsOn = next.CheckUpdates;
            UpdateBar.Message = string.Format(Strings.UpdateReady, next.Update);
            UpdateBar.IsOpen = next.Update != null && next.Update != hiddenUpdate;
            foreach (var row in features)
            {
                var latest = next.Features.FirstOrDefault(f => f.Key == row.Key);
                if (latest != null) row.On = latest.On;
            }

            var added = before == null ? null : next.Devices.FirstOrDefault(p => !before.Devices.Any(old => old.Id == p.Id));
            selected = added ?? next.Devices.FirstOrDefault(p => p.Id == selected?.Id)
                ?? next.Devices.FirstOrDefault(p => p.Connected) ?? next.Devices.FirstOrDefault();

            if (before == null || added != null) Nav.SelectedItem = HomeNav;
            if (next.Pairing != null && next.Pairing.Expires != codeExpires)
            {
                cancelling = false;
                FeedbackBar.IsOpen = false;
                Nav.SelectedItem = DevicesNav;
                DrawCode(next.Pairing);
                ScrollToTop();
            }
            else if (next.Pairing == null && codeExpires != 0)
            {
                if (!cancelling && added == null) Feedback(Strings.Expired, InfoBarSeverity.Warning);
                else FeedbackBar.IsOpen = false;
                ClearCode();
                cancelling = false;
            }
            RenderPage();
        }
        finally { applying = false; }

        if (next.Activate)
        {
            if (AppWindow.Presenter is OverlappedPresenter { State: OverlappedPresenterState.Minimized } minimized)
                minimized.Restore();
            Activate();
        }
    }

    private void TogglePane(TitleBar sender, object args) => Nav.IsPaneOpen = !Nav.IsPaneOpen;
    private void ScrollToTop() => Scroller.ChangeView(null, 0, null, true);

    private void Navigate(NavigationView sender, NavigationViewSelectionChangedEventArgs args)
    {
        if (state == null || applying) return;
        if (state.Pairing != null && args.SelectedItem as NavigationViewItem != DevicesNav) CancelPair(null, null);
        FeedbackBar.IsOpen = false;
        RenderPage();
        ScrollToTop();
    }

    private void RenderPage()
    {
        var item = Nav.SelectedItem as NavigationViewItem;
        var home = item == HomeNav;
        var settings = item == SettingsNav;
        var devices = item == DevicesNav;
        var notifications = item == NotificationsNav;
        var pairing = state.Pairing != null && !cancelling && devices;
        var welcome = selected == null && !settings && !pairing;
        var activity = !welcome && !settings && !devices;
        TopBar.Subtitle = selected == null ? "" : $"{selected.Name} · {selected.Connection}";
        SidebarName.Text = selected?.Name ?? Strings.Phone;
        SidebarConnection.Text = selected?.Connection ?? Strings.NoPhone;
        SidebarDot.Visibility = ShowIf(selected?.Connected == true);
        NoticeCount.Value = selected?.Notifications.Length ?? 0;
        NoticeCount.Visibility = ShowIf(NoticeCount.Value > 0);
        Heading.Text = settings ? Strings.Settings : pairing ? Strings.Pair : welcome ? Strings.Welcome :
            devices ? Strings.Devices : home ? Strings.Home : Strings.Notifications;
        Subheading.Text = notifications && selected != null ? selected.Name : "";
        Subheading.Visibility = ShowIf(!string.IsNullOrEmpty(Subheading.Text));
        WelcomePage.Visibility = ShowIf(welcome);
        PairPage.Visibility = ShowIf(pairing);
        ActivityPage.Visibility = ShowIf(activity);
        DevicesPage.Visibility = ShowIf(devices && !pairing && !welcome);
        AddPhone.Visibility = DevicesPage.Visibility;
        SettingsPage.Visibility = ShowIf(settings);
        if (DevicesPage.Visibility == Visibility.Visible)
        {
            foreach (var d in state.Devices) d.Selected = d.Id == selected?.Id;
            DevicesList.ItemsSource = state.Devices;
        }
        if (!activity)
        {
            DismissAllBtn.Visibility = Visibility.Collapsed;
            return;
        }

        Overview.Visibility = ShowIf(home);
        DeviceName.Text = selected.Name;
        DeviceModel.Text = selected.ModelCaption;
        DeviceModel.Visibility = ShowIf(!string.IsNullOrEmpty(selected.ModelCaption));
        Connection.Text = selected.Connection;
        OnlineDot.Visibility = ShowIf(selected.Connected);
        var hasBattery = selected.Connected && selected.Status?.Battery != null;
        BatteryPill.Visibility = ShowIf(hasBattery);
        if (hasBattery)
        {
            BatteryIcon.Glyph = selected.Status.BatteryGlyph;
            BatteryText.Text = selected.Status.BatterySummary;
        }
        var hasNetwork = selected.Connected && !string.IsNullOrEmpty(selected.Status?.NetworkLabel);
        NetworkPill.Visibility = ShowIf(hasNetwork);
        if (hasNetwork)
        {
            NetworkIcon.Glyph = selected.Status.NetworkGlyph;
            NetworkText.Text = selected.Status.NetworkLabel;
        }
        LastSeenText.Text = selected.Connected ? "" : selected.Details ?? "";
        LastSeenText.Visibility = ShowIf(!selected.Connected && !string.IsNullOrEmpty(LastSeenText.Text));
        OfflineNote.IsOpen = !selected.Connected;
        MirrorBar.IsOpen = selected.Mirroring;
        NowPlaying.Visibility = ShowIf(home && selected.Player != null);
        if (selected.Player is { } player)
        {
            PlayerApp.Text = player.App ?? "";
            PlayerApp.Visibility = ShowIf(!string.IsNullOrWhiteSpace(player.App));
            Track.Text = player.Title ?? player.App ?? "";
            Artist.Text = string.IsNullOrWhiteSpace(player.Artist) ? "" : player.Artist;
            Artist.Visibility = ShowIf(!string.IsNullOrWhiteSpace(player.Artist));
            Previous.IsEnabled = player.CanPrevious;
            Next.IsEnabled = player.CanNext;
            PlayPause.IsEnabled = player.CanToggle;
            PlayIcon.Glyph = player.Glyph;
            AutomationProperties.SetName(PlayPause, player.Action);
            ToolTipService.SetToolTip(PlayPause, player.Action);
        }
        RecentHeader.Visibility = ShowIf(home);
        LivePanel.Visibility = ShowIf(selected.Live.Length != 0);
        LiveItems.ItemsSource = selected.Live;
        var messages = selected.Notifications.OrderByDescending(n => n.Time).ToArray();
        foreach (var message in messages) message.CanDismiss = selected.Connected;
        DismissAllBtn.Visibility = ShowIf(notifications && selected.Connected && messages.Any(m => m.Key != null));
        Inbox.ItemsSource = home ? messages.Take(3).ToArray() : messages;
        ViewAll.Visibility = ShowIf(messages.Length > 3);
        EmptyInbox.Visibility = ShowIf(messages.Length == 0);
        var on = features.Any(f => f.Key == "notifications" && f.On);
        EmptyHeadline.Text = on ? Strings.Empty : Strings.Paused;
        EmptyDescription.Text = on ? Strings.EmptyHelp : Strings.PausedHelp;
        OpenSettingsBtn.Visibility = ShowIf(!on);
    }

    private void DrawCode(Pairing code)
    {
        codeExpires = code.Expires;
        // Rasterize whole modules, including the white margin from the host.
        const int scale = 8;
        int width = code.Side * scale;
        var image = new WriteableBitmap(width, width);
        var pixels = new byte[width * width * 4];
        for (int y = 0; y < width; y++)
        {
            for (int x = 0; x < width; x++)
            {
                int i = (y * width + x) * 4;
                byte color = code.Bits[y / scale * code.Side + x / scale] == '1' ? (byte)0 : (byte)255;
                pixels[i] = pixels[i + 1] = pixels[i + 2] = color;
                pixels[i + 3] = 255;
            }
        }
        using (var stream = image.PixelBuffer.AsStream()) stream.Write(pixels);
        image.Invalidate();
        CodeImage.Source = image;
        Tick();
        expiry.Start();
    }

    private void Tick()
    {
        long seconds = Math.Max(0, (codeExpires - DateTimeOffset.UtcNow.ToUnixTimeMilliseconds() + 999) / 1000);
        Lifetime.Text = string.Format(Strings.Expires, $"{seconds / 60}:{seconds % 60:00}");
        if (seconds == 0)
        {
            expiry.Stop();
            CodeImage.Source = null;
        }
    }

    private void ClearCode()
    {
        expiry.Stop();
        CodeImage.Source = null;
        codeExpires = 0;
    }

    private void Pair(object sender, RoutedEventArgs e)
    {
        FeedbackBar.IsOpen = false;
        Send(new("pair"));
    }

    private void CancelPair(object sender, RoutedEventArgs e)
    {
        cancelling = true;
        FeedbackBar.IsOpen = false;
        ClearCode();
        Send(new("cancelPairing"));
    }

    private void OpenDevices(object sender, RoutedEventArgs e) => Nav.SelectedItem = DevicesNav;
    private void AllNotifications(object sender, RoutedEventArgs e) => Nav.SelectedItem = NotificationsNav;
    private void OpenSettings(object sender, RoutedEventArgs e) => Nav.SelectedItem = SettingsNav;

    private void DismissAll(object sender, RoutedEventArgs e)
    {
        if (selected?.Connected != true) return;
        foreach (var message in selected.Notifications)
        {
            if (message.Key != null) Send(new("dismiss", Id: selected.Id, Key: message.Key));
        }
    }

    private Phone PhoneFor(object sender) => state.Devices.FirstOrDefault(d => d.Id == (string)((Button)sender).Tag);

    private void SelectPhone(object sender, RoutedEventArgs e)
    {
        if (PhoneFor(sender) is not { } phone) return;
        selected = phone;
        Nav.SelectedItem = HomeNav;
    }

    private async void Forget(object sender, RoutedEventArgs e)
    {
        if (confirming || PhoneFor(sender) is not { } phone) return;
        var confirm = new ContentDialog
        {
            XamlRoot = Root.XamlRoot,
            Title = Strings.Forget,
            Content = string.Format(Strings.ConfirmForget, phone.Name),
            PrimaryButtonText = Strings.Forget,
            CloseButtonText = Strings.Cancel,
            DefaultButton = ContentDialogButton.Close
        };
        confirming = true;
        try
        {
            if (await confirm.ShowAsync() == ContentDialogResult.Primary)
                Send(new("forget", Id: phone.Id));
        }
        finally { confirming = false; }
    }

    private void FeatureToggled(object sender, RoutedEventArgs e)
    {
        if (applying || sender is not ToggleSwitch { IsLoaded: true, Tag: string key } toggle) return;
        var row = features?.FirstOrDefault(f => f.Key == key);
        if (row == null || row.On == toggle.IsOn) return;
        // The next snapshot confirms the change or restores the value on a write error.
        row.On = toggle.IsOn;
        Send(new("set", Feature: key, On: row.On));
    }

    private void Startup(object sender, RoutedEventArgs e)
    {
        if (!applying && state != null) Send(new("startup", On: StartAtLogin.IsOn));
    }

    private void ToggleUpdates(object sender, RoutedEventArgs e)
    {
        if (!applying && state != null) Send(new("checkUpdates", On: UpdateChecks.IsOn));
    }

    private void OpenUpdate(object sender, RoutedEventArgs e) => Send(new("openUpdate"));

    // Until the window opens again, or there is a newer version still.
    private void HideUpdate(InfoBar sender, object args) => hiddenUpdate = state?.Update;

    private void StopMirror(object sender, RoutedEventArgs e) => Send(new("stopMirror"));

    private void Dismiss(object sender, RoutedEventArgs e)
    {
        if (selected?.Connected == true && ((Button)sender).Tag is string key)
            Send(new("dismiss", Id: selected.Id, Key: key));
    }

    private void Media(object sender, RoutedEventArgs e)
    {
        if (selected?.Player is not { } player) return;
        var command = (string)((Button)sender).Tag;
        if (command == "toggle") command = player.Playing ? "pause" : "play";
        Send(new("media", Id: selected.Id, Source: player.Source, Command: command));
    }

    private void CopyPairLink(object sender, RoutedEventArgs e)
    {
        if (state.Pairing != null && codeExpires > DateTimeOffset.UtcNow.ToUnixTimeMilliseconds())
            Copy(state.Pairing.Uri, Strings.LinkCopied);
    }

    private void CopyFingerprint(object sender, RoutedEventArgs e) => Copy(state.Fingerprint, Strings.Copied);

    private void Copy(string text, string feedback)
    {
        try
        {
            var content = new DataPackage();
            content.SetText(text);
            Clipboard.SetContent(content);
            Clipboard.Flush();
            Feedback(feedback, InfoBarSeverity.Success);
        }
        catch (Exception ex) when (ex is COMException or UnauthorizedAccessException or InvalidOperationException)
        {
            Feedback(Strings.CopyFailed, InfoBarSeverity.Warning);
        }
    }

    private void Feedback(string message, InfoBarSeverity severity)
    {
        if (closing) return;
        FeedbackBar.Message = message;
        FeedbackBar.Severity = severity;
        FeedbackBar.IsOpen = true;
    }
}
