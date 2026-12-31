#Requires -Version 7.0
[CmdletBinding()]
param(
    [switch] $Installer,
    [string] $Target
)

$ErrorActionPreference = 'Stop'
Set-StrictMode -Version Latest
Push-Location $PSScriptRoot
try {
    $gradle = Get-Content '../app/build.gradle.kts' -Raw
    if ($gradle -notmatch '(?m)^\s*versionName\s*=\s*"(\d+\.\d+\.\d+)"') { throw 'Missing numeric Android versionName' }
    $version = $Matches[1]
    $baseName = "ii-tools-windows-$version"
    $targetArgs = @()
    $build = 'target/release'
    if ($Target) {
        $targetArgs = @('--target', $Target)
        $build = "target/$Target/release"
    }
    if ($IsWindows) {
        $env:CARGO_TARGET_X86_64_PC_WINDOWS_MSVC_RUSTFLAGS = '-C target-feature=+crt-static'
    }

    cargo build --locked --release @targetArgs
    if ($LASTEXITCODE) { throw 'Cannot build the Windows host' }
    # The self-contained WinUI build includes compiled XAML and the PRI index.
    # Start with an empty output so old runtime files cannot enter an update.
    if (Test-Path "$build/ui") { Remove-Item -LiteralPath "$build/ui" -Recurse -Force }
    dotnet build ui/ii-tools-ui.csproj --configuration Release "-p:Version=$version" --output "$build/ui"
    if ($LASTEXITCODE) { throw 'Cannot build the WinUI 3 window' }
    foreach ($file in @(
        'ii-tools-ui.exe', 'ii-tools-ui.dll', 'ii-tools-ui.pri', 'App.xbf', 'MainWindow.xbf',
        'Microsoft.WinUI.dll', 'Microsoft.ui.xaml.dll', 'Microsoft.UI.Xaml.Controls.dll',
        'Microsoft.UI.Xaml.Controls.pri', 'Microsoft.WindowsAppRuntime.dll', 'coreclr.dll',
        'logo.png', 'ii-tools.ico'
    )) {
        if (!(Test-Path -LiteralPath "$build/ui/$file" -PathType Leaf)) { throw "Missing WinUI file: $file" }
    }

    foreach ($folder in @('target/package', 'target/dist')) {
        if (Test-Path $folder) { Remove-Item -LiteralPath $folder -Recurse -Force }
        New-Item -ItemType Directory -Path $folder | Out-Null
    }
    Copy-Item "$build/ii-tools-windows.exe" 'target/package'
    Copy-Item "$build/ui" 'target/package' -Recurse
    Copy-Item '../LICENSE', 'ThirdParty.txt' 'target/package'
    $zip = "target/dist/$baseName-x64.zip"
    [IO.Compression.ZipFile]::CreateFromDirectory(
        (Resolve-Path 'target/package').Path, (Join-Path $PSScriptRoot $zip),
        [IO.Compression.CompressionLevel]::Optimal, $false)
    $assets = @($zip)
    if ($Installer) {
        $compiler = Get-Command ISCC.exe -ErrorAction SilentlyContinue
        $iscc = if ($compiler) { $compiler.Source } else { "${env:ProgramFiles(x86)}\Inno Setup 6\ISCC.exe" }
        & $iscc /Qp "/DAppVersion=$version" setup.iss
        if ($LASTEXITCODE) { throw 'Cannot build the Windows installer' }
        $assets += "target/dist/$baseName-x64-setup.exe"
    }
    $checksums = $assets | ForEach-Object {
        $digest = (Get-FileHash -Algorithm SHA256 -LiteralPath $_).Hash.ToLowerInvariant()
        "$digest  $(Split-Path $_ -Leaf)"
    }
    # release.yml verifies the checksums on Linux.
    $sumsFile = Join-Path $PSScriptRoot "target/dist/$baseName-SHA256SUMS.txt"
    [IO.File]::WriteAllText($sumsFile, (($checksums -join "`n") + "`n"), [Text.Encoding]::ASCII)
    Get-ChildItem target/dist | Select-Object Name, Length
} finally {
    Pop-Location
}
