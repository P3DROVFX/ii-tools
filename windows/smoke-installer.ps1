# Installs, updates and removes the app while it runs, as a user with it in the
# notification area would. Only for a machine without ii tools: it uses the real folders.
$ErrorActionPreference = 'Stop'
$setup = (Get-Item "$PSScriptRoot/target/dist/*-x64-setup.exe").FullName
$app = "$env:LOCALAPPDATA\Programs\ii tools"
$exe = "$app\ii-tools-windows.exe"
if (Test-Path -LiteralPath $app) { throw 'ii tools is already installed here' }

function Invoke-Quiet($file, $what) {
    $run = Start-Process -FilePath $file -ArgumentList '/VERYSILENT', '/SUPPRESSMSGBOXES', '/NORESTART' -PassThru
    if (!$run.WaitForExit(180000)) { $run.Kill(); throw "$what did not finish" }
    if ($run.ExitCode) { throw "$what failed with code $($run.ExitCode)" }
}
function Start-App {
    $process = Start-Process -FilePath $exe -ArgumentList '--background' -PassThru
    if (!$process.WaitForInputIdle(15000)) { throw 'The tray did not start' }
    $process
}

$process = $null
try {
    Invoke-Quiet $setup 'The first install'
    $process = Start-App
    Invoke-Quiet $setup 'The update'
    if (!$process.WaitForExit(1000) -or $process.ExitCode) { throw 'The update did not close the app' }
    $process = Start-App
    Invoke-Quiet "$app\unins000.exe" 'The removal'
    if (!$process.WaitForExit(1000) -or $process.ExitCode) { throw 'The removal did not close the app' }
    if (Test-Path -LiteralPath $exe) { throw 'The removal left the app behind' }
} finally {
    if ($process -and !$process.HasExited) { $process.Kill() }
}
