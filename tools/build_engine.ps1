# Build the WASM engine into dist/engine/: zandronum.js + zandronum.wasm, and the
# engine's own data files zandronum.pk3 and skulltag_actors.pk3 (built from
# engine/wadsrc* with the release's zipdir, byte-identical to the 3.2.1 release).
#
#   powershell -File tools/build_engine.ps1 [-Version 3.2.1|3.3] [-Debug] [-Clean] [-Jobs N]
#
# -Version 3.3 builds engine33/ (3.3-alpha r260925-2352, for MM8BDM and the 3.3 servers) into
# dist/engine33/; the default is 3.2.1 (engine/ into dist/engine/).
#
# Needs emsdk: EMSDK, else ..\..\tools\emsdk (two folders up from the repository).
# The native host tools (lemon, re2c, zipdir) are built with MSVC from
# C:\BuildTools (tools/build_host.cmd). Every compile runs at Idle priority, in this console
# (Start-Low): full-priority builds disrupt other programs.
param([string]$Version = '3.2.1', [switch]$Debug, [switch]$Clean, [int]$Jobs = 0)
$ErrorActionPreference = 'Continue'
$repo  = Split-Path $PSScriptRoot -Parent
if ($Version -eq '3.3') { $tree = 'engine33'; $suffix = '33' } elseif ($Version -eq '3.2.1') { $tree = 'engine'; $suffix = '' } else { throw "-Version: 3.2.1 or 3.3" }
$emsdk = if ($env:EMSDK) { $env:EMSDK } else { Join-Path $repo '..\..\tools\emsdk' }

# Ninja and CMake from the VS Build Tools; never the msys2 cmake that sits first on PATH.
$cmake = 'C:\BuildTools\Common7\IDE\CommonExtensions\Microsoft\CMake\CMake\bin\cmake.exe'
$ninja = 'C:\BuildTools\Common7\IDE\CommonExtensions\Microsoft\CMake\Ninja\ninja.exe'

function Start-Low([string]$exe, [string[]]$argv) {
    # The process in this console (never a new window), at Idle priority from the start: everything it
    # starts afterwards inherits that. (Never cmd's `start` from PowerShell: 5.1 drops its empty ""
    # title, and start then asks Windows to open the wrong thing: an "open with" dialog.)
    # A .cmd/.bat goes through cmd.exe itself.
    if ($exe -match '\.(cmd|bat)$') { $argv = @('/d', '/c', $exe) + @($argv); $exe = Join-Path $env:SystemRoot 'System32\cmd.exe' }
    $quoted = (@($argv) | ForEach-Object { if ($_ -match '[\s"]') { '"' + ($_ -replace '"', '\"') + '"' } else { $_ } }) -join ' '
    $sp = @{ FilePath = $exe; NoNewWindow = $true; PassThru = $true }
    if ($quoted) { $sp.ArgumentList = $quoted }
    $p = Start-Process @sp
    $null = $p.Handle                       # (keeps the exit code readable)
    try { $p.PriorityClass = 'Idle' } catch { }
    $p.WaitForExit()
    return $p.ExitCode
}

# 1. native host tools
$hostTools = Join-Path $repo 'build\host'
if (Start-Low (Join-Path $repo 'tools\build_host.cmd') @()) { throw "host tools failed" }

# 2. the engine's pk3s
$out = Join-Path $repo "dist\engine$suffix"
New-Item -ItemType Directory -Force $out | Out-Null
$zipdir = Join-Path $hostTools 'zipdir\zipdir.exe'
foreach ($p in @(@('zandronum.pk3', 'wadsrc'), @('skulltag_actors.pk3', 'wadsrc_st'))) {
    & $zipdir -udfq (Join-Path $out $p[0]) (Join-Path $repo "$tree\$($p[1])\static") | Out-Null
    if ($LASTEXITCODE) { throw "zipdir $($p[0]) failed" }
}
# (the release's own files, if they are around: say whether ours match)
$official = if ($Version -eq '3.3') { Join-Path $repo '..\..\sources\zandronum-3.3-r260925\win' } else { Join-Path $repo '..\..\sources\zandronum-mp-research\zandronum-3.2.1-linux' }
if (Test-Path $official) {
    foreach ($n in 'zandronum.pk3', 'skulltag_actors.pk3') {
        $a = (Get-FileHash (Join-Path $out $n) -Algorithm MD5).Hash
        $b = (Get-FileHash (Join-Path $official $n) -Algorithm MD5).Hash
        '{0,-20} {1}  {2}' -f $n, $a, $(if ($a -eq $b) { "matches the $Version release" } else { "DIFFERS from the release ($b)" })
    }
}

# 3. the engine
$env:EMSDK_QUIET = '1'
. (Join-Path $emsdk 'emsdk_env.ps1') *> $null   # native stderr: keep errors non-fatal here
$type  = if ($Debug) { 'Debug' } else { 'Release' }
$build = Join-Path $repo "build\engine$suffix-$($type.ToLower())"
if ($Clean -and (Test-Path $build)) { Remove-Item -Recurse -Force $build }

& emcmake $cmake -S (Join-Path $repo "$tree\web") -B $build -G Ninja "-DCMAKE_MAKE_PROGRAM=$ninja" "-DCMAKE_BUILD_TYPE=$type" `
    "-DHOST_TOOLS=$($hostTools -replace '\\','/')" "-DCMAKE_POLICY_VERSION_MINIMUM=3.5" | Out-Null
if ($LASTEXITCODE) { throw "configure failed" }
$buildArgs = @('--build', $build)
if ($Jobs -gt 0) { $buildArgs += @('-j', "$Jobs") }
if (Start-Low $cmake $buildArgs) { throw "build failed" }

Copy-Item (Join-Path $build 'zandronum.js'), (Join-Path $build 'zandronum.wasm') $out -Force
Get-ChildItem $out | ForEach-Object { '{0,-22} {1,12:N0} bytes' -f $_.Name, $_.Length }
