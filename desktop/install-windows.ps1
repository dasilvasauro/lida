<#
.SYNOPSIS
  Instala, atualiza ou remove o Lida ou o Lida Essential para Windows (sem administrador).

.EXAMPLE
  .\desktop\install-windows.ps1
  .\desktop\install-windows.ps1 -Edition essential -Autostart
  .\desktop\install-windows.ps1 -Edition essential -Uninstall
#>
param(
  [ValidateSet('standard', 'essential')]
  [string]$Edition = 'standard',
  [switch]$Autostart,
  [switch]$Uninstall,
  [switch]$Purge
)

$ErrorActionPreference = 'Stop'

$IsEssential = $Edition -eq 'essential'
$AppName     = if ($IsEssential) { 'Lida Essential' } else { 'Lida' }
$WinDirName  = if ($IsEssential) { 'LidaEssential' } else { 'Lida' }
$CliName     = if ($IsEssential) { 'lida-essential' } else { 'lida' }
$DesktopName = if ($IsEssential) { 'lida-essential-desktop' } else { 'lida-desktop' }
$RunName     = if ($IsEssential) { 'LidaEssential' } else { 'Lida' }
$ExtraArg    = if ($IsEssential) { '--essential' } else { '' }

$Here     = Split-Path -Parent $MyInvocation.MyCommand.Path
$Repo     = Split-Path -Parent $Here
$DataDir  = Join-Path $env:LOCALAPPDATA $WinDirName
$ConfDir  = Join-Path $env:APPDATA $WinDirName
$AppDir   = Join-Path $DataDir 'app'
$DeskDir  = Join-Path $DataDir 'desktop'
$VenvDir  = Join-Path $DataDir 'venv'
$BinDir   = Join-Path $DataDir 'bin'
$StartDir = Join-Path $env:APPDATA 'Microsoft\Windows\Start Menu\Programs'
$LnkPath  = Join-Path $StartDir "$AppName.lnk"
$RunKey   = 'HKCU:\Software\Microsoft\Windows\CurrentVersion\Run'

function Say($msg)  { Write-Host "> $msg" -ForegroundColor Cyan }
function Ok($msg)   { Write-Host "OK: $msg" -ForegroundColor Green }
function Warn($msg) { Write-Host "! $msg" -ForegroundColor Yellow }

if ($Uninstall) {
  Say "Removendo $AppName..."
  if (Test-Path $LnkPath) { Remove-Item $LnkPath -Force }
  try { Remove-ItemProperty -Path $RunKey -Name $RunName -ErrorAction SilentlyContinue } catch {}
  foreach ($d in @($AppDir, $DeskDir, $VenvDir, $BinDir)) {
    if (Test-Path $d) { Remove-Item $d -Recurse -Force }
  }
  if ($Purge) {
    foreach ($d in @($DataDir, $ConfDir)) {
      if (Test-Path $d) { Remove-Item $d -Recurse -Force }
    }
    Ok "$AppName removido junto com os dados locais."
  } else {
    Ok "$AppName removido. Seus dados continuam em $DataDir (use -Purge para apagar)."
  }
  exit 0
}

if (-not (Test-Path (Join-Path $Repo 'index.html'))) {
  throw "Rode este script de dentro do repositorio do Lida (pasta desktop\)."
}

# Localiza Python 3.10+
$PyExe = $null
foreach ($cand in @('py', 'python', 'python3')) {
  $cmd = Get-Command $cand -ErrorAction SilentlyContinue
  if ($cmd) {
    try {
      $ver = if ($cand -eq 'py') { & $cand -3 -c "import sys; print(sys.executable)" 2>$null } else { & $cand -c "import sys; print(sys.executable)" 2>$null }
      if ($ver -and (Test-Path $ver.Trim())) {
        $PyExe = $ver.Trim()
        break
      }
    } catch {}
  }
}
if (-not $PyExe) {
  throw "Python 3 nao encontrado. Instale via 'winget install Python.Python.3.12' ou baixe o pacote .zip pronto nas Releases do GitHub."
}
Ok "Python: $PyExe"

$VenvPy  = Join-Path $VenvDir 'Scripts\python.exe'
$VenvPyw = Join-Path $VenvDir 'Scripts\pythonw.exe'
$VenvPip = Join-Path $VenvDir 'Scripts\pip.exe'

if (-not (Test-Path $VenvPy)) {
  Say "Criando ambiente Python isolado em $VenvDir..."
  & $PyExe -m venv $VenvDir
}

$hasQt = $false
try {
  & $VenvPy -c "import PySide6.QtWebEngineWidgets" 2>$null
  if ($LASTEXITCODE -eq 0) { $hasQt = $true }
} catch {}

if (-not $hasQt) {
  Say "Instalando PySide6 (pode levar alguns minutos na primeira vez)..."
  & $VenvPip install --upgrade --quiet pip
  & $VenvPip install --quiet PySide6
}
Ok "PySide6 pronto."

Say "Copiando arquivos do $AppName..."
New-Item -ItemType Directory -Force -Path $AppDir, $DeskDir, $BinDir, $ConfDir | Out-Null
Get-ChildItem $AppDir -Force | Remove-Item -Recurse -Force -ErrorAction SilentlyContinue
$DeskPkg = Join-Path $DeskDir 'lida_desktop'
if (Test-Path $DeskPkg) { Remove-Item $DeskPkg -Recurse -Force }

foreach ($it in @('index.html', 'essential.html', 'manifest.webmanifest', 'manifest-essential.webmanifest', 'css', 'js', 'fonts', 'icons', 'sounds')) {
  $src = Join-Path $Repo $it
  if (Test-Path $src) {
    Copy-Item $src -Destination $AppDir -Recurse -Force
  }
}
Copy-Item (Join-Path $Here 'lida_desktop') -Destination $DeskPkg -Recurse -Force

# Script lançador sem console (não depende de PYTHONPATH no ambiente)
$LauncherPy = Join-Path $DataDir 'launch.pyw'
@"
import os, sys
sys.path.insert(0, r"$DeskDir")
os.environ["LIDA_EDITION"] = "$Edition"
from lida_desktop.app import main
sys.exit(main(force_edition="$Edition"))
"@ | Set-Content -Path $LauncherPy -Encoding UTF8

# Shims de linha de comando (.cmd)
$DesktopCmd = Join-Path $BinDir "$DesktopName.cmd"
$CliCmd     = Join-Path $BinDir "$CliName.cmd"
@"
@echo off
start "" "$VenvPyw" "$LauncherPy" %*
"@ | Set-Content -Path $DesktopCmd -Encoding ASCII

@"
@echo off
set "PYTHONPATH=$DeskDir;%PYTHONPATH%"
set "LIDA_EDITION=$Edition"
"$VenvPy" -m lida_desktop.cli $ExtraArg %*
"@ | Set-Content -Path $CliCmd -Encoding ASCII

# Adiciona $BinDir ao PATH do usuario se ainda nao estiver
$UserPath = [Environment]::GetEnvironmentVariable('Path', 'User')
if ($UserPath -notlike "*$BinDir*") {
  $NextPath = if ($UserPath) { "$UserPath;$BinDir" } else { $BinDir }
  [Environment]::SetEnvironmentVariable('Path', $NextPath, 'User')
  Ok "Adicionado $BinDir ao PATH do usuario (reabra o terminal para usar '$CliName')."
}

# Atalho no Menu Iniciar
$Wsh = New-Object -ComObject WScript.Shell
$Sc  = $Wsh.CreateShortcut($LnkPath)
$Sc.TargetPath       = $VenvPyw
$Sc.Arguments        = "`"$LauncherPy`""
$Sc.WorkingDirectory = $DataDir
$Sc.IconLocation     = Join-Path $AppDir $(if ($IsEssential) { 'icons\essential.ico' } else { 'icons\favicon.ico' })
$Sc.Description      = if ($IsEssential) { 'Lida Essential - Tarefas, habitos e foco' } else { 'Lida - Tarefas e habitos' }
$Sc.Save()
Ok "Atalho criado no Menu Iniciar: $AppName"

if ($Autostart) {
  $CmdLine = "`"$VenvPyw`" `"$LauncherPy`" --background"
  Set-ItemProperty -Path $RunKey -Name $RunName -Value $CmdLine
  Ok "Inicializacao automatica na bandeja ativada."
}

$Shortcut = if ($IsEssential) { 'Ctrl+Alt+E' } else { 'Ctrl+Alt+L' }
Write-Host ""
Ok "$AppName instalado com sucesso!"
Write-Host "  Abrir pelo Menu Iniciar ou: $DesktopName"
Write-Host "  Widget rapido na bandeja:   clique no icone ou pressione $Shortcut (personalizavel)"
Write-Host "  Terminal:                   $CliName --help"
Write-Host "  Pasta de OAuth:             $ConfDir"
