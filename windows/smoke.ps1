# Exercise the packaged executables with an empty, temporary identity. No phone
# or capture device is needed, and the test never starts a mirror.
$ErrorActionPreference = 'Stop'
$root = Join-Path ([IO.Path]::GetTempPath()) ("ii-smoke-" + [Guid]::NewGuid())
$archive = Get-Item "$PSScriptRoot/target/dist/*-x64.zip"
Expand-Archive -LiteralPath $archive.FullName -DestinationPath $root
$exe = Join-Path $root 'ii-tools-windows.exe'
$panel = [IO.Path]::GetFullPath((Join-Path $root 'ui/ii-tools-ui.exe'))
$process = $null
try {
    if (Get-Process -Name ii-tools-windows -ErrorAction SilentlyContinue) {
        throw 'Close the running ii tools host before the smoke test'
    }
    if (!(Test-Path $panel)) { throw 'Missing WinUI app' }
    $process = Start-Process -FilePath $exe -ArgumentList '--background', '--state-dir', "`"$root\state`"" -PassThru
    if (!$process.WaitForInputIdle(15000)) { throw 'The tray did not start' }
    # Without this key Windows drops the notifications of the portable app.
    $app = Get-ItemProperty 'HKCU:\Software\Classes\AppUserModelId\dev.ii.tools.windows'
    if ($app.DisplayName -ne 'ii tools' -or !(Test-Path -LiteralPath $app.IconUri)) {
        throw 'The app is not registered for notifications'
    }
    foreach ($launch in 1..2) {
        $other = Start-Process -FilePath $exe -PassThru
        if (!$other.WaitForExit(10000) -or $other.ExitCode) { throw 'The second launch did not forward to the host' }
        $limit = [DateTime]::UtcNow.AddSeconds(20)
        do {
            Start-Sleep -Milliseconds 250
            $window = Get-Process -Name ii-tools-ui -ErrorAction SilentlyContinue |
                Where-Object { $_.Path -eq $panel -and $_.MainWindowTitle -eq 'ii tools' }
        } while (!$window -and [DateTime]::UtcNow -lt $limit)
        if (!$window -or !$window.Responding) { throw 'No responsive WinUI window' }
        if (!$window.CloseMainWindow() -or !$window.WaitForExit(10000)) { throw 'The window did not exit' }
        if ($process.HasExited) { throw 'Closing the window killed the tray' }
    }
    $quit = Start-Process -FilePath $exe -ArgumentList '--quit' -PassThru
    if (!$quit.WaitForExit(10000) -or $quit.ExitCode -or !$process.WaitForExit(10000) -or $process.ExitCode) {
        throw 'The notification area process did not exit cleanly'
    }
} finally {
    if ($process -and !$process.HasExited) { $process.Kill(); $process.WaitForExit() }
    Remove-Item -LiteralPath $root -Recurse -Force
}
