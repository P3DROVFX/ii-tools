using Microsoft.UI.Xaml;
using System.Diagnostics;
using System.Runtime.InteropServices;

namespace IiTools;

public partial class App : Application
{
    [DllImport("shell32.dll", CharSet = CharSet.Unicode, ExactSpelling = true)]
    private static extern int SetCurrentProcessExplicitAppUserModelID(string appId);

    private MainWindow window;

    public App() => InitializeComponent();

    protected override void OnLaunched(LaunchActivatedEventArgs args)
    {
        if (Environment.GetCommandLineArgs() is not [_, "--stdio"])
        {
            var host = Path.Combine(AppContext.BaseDirectory, "..", "ii-tools-windows.exe");
            if (File.Exists(host)) Process.Start(host);
            Exit();
            return;
        }
        SetCurrentProcessExplicitAppUserModelID("dev.ii.tools.windows");
        window = new MainWindow();
        window.Activate();
        window.ReadHost();
    }
}
