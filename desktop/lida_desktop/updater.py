"""Verificação e instalação de atualizações dentro do app (focado no Lida Essential).

No Windows (executável empacotado com PyInstaller):
  1. Consulta a API de Releases do GitHub (`dasilvasauro/lida`).
  2. Baixa `Lida-Essential-Windows.zip` para uma pasta temporária e extrai com segurança.
  3. Gera um script PowerShell temporário que aguarda o fechamento do processo atual,
     substitui os binários na pasta de instalação (mantendo os dados em %LOCALAPPDATA%/%APPDATA%)
     e reabre o `LidaEssential.exe` automaticamente.
"""

import json
import os
import re
import shutil
import subprocess
import sys
import urllib.error
import urllib.request
import zipfile
from pathlib import Path

from . import VERSION, paths

REPO = "dasilvasauro/lida"
RELEASES_URL = f"https://api.github.com/repos/{REPO}/releases?per_page=12"
WIN_ASSET = "Lida-Essential-Windows.zip"
UPDATER_DIR_NAME = "Lida-Essential-Windows_updater"
UPDATER_ZIP_NAME = "Lida-Essential-Windows_updater.zip"
_STAGE_RANK = {"dev": 0, "alpha": 1, "alfa": 1, "beta": 2, "rc": 3, "": 4}
_VER_RE = re.compile(r"^v?(\d+)\.(\d+)\.(\d+)(?:-([a-zA-Z]+)[.-]?(\d+))?")


def parse_version(v):
    """Converte 'v3.0.0-alfa.27' em tupla comparável."""
    m = _VER_RE.match(str(v or "").strip())
    if not m:
        return ((0, 0, 0), -1, 0)
    core = (int(m.group(1)), int(m.group(2)), int(m.group(3)))
    stage = (m.group(4) or "").lower()
    num = int(m.group(5) or 0)
    return (core, _STAGE_RANK.get(stage, 0), num)


def is_newer(remote, current=VERSION):
    return parse_version(remote) > parse_version(current)


def _fetch_releases(timeout=12):
    req = urllib.request.Request(
        RELEASES_URL,
        headers={
            "Accept": "application/vnd.github+json",
            "User-Agent": f"LidaEssential/{VERSION}",
        },
    )
    with urllib.request.urlopen(req, timeout=timeout) as resp:
        return json.loads(resp.read().decode("utf-8"))


def select_latest_release(releases):
    """Escolhe a release não-rascunho de maior versão (priorizando releases com pacotes do Lida Essential)."""
    valid = [r for r in (releases or []) if isinstance(r, dict) and not r.get("draft") and r.get("tag_name")]
    if not valid:
        return None
    essential_only = [
        r
        for r in valid
        if any(str(a.get("name") or "").lower().startswith("lida-essential") for a in (r.get("assets") or []))
    ]
    pool = essential_only or valid
    pool.sort(key=lambda r: parse_version(r.get("tag_name")), reverse=True)
    return pool[0]


def find_windows_asset(release):
    for a in (release or {}).get("assets") or []:
        name = str(a.get("name") or "")
        if name.lower() == WIN_ASSET.lower() and a.get("browser_download_url"):
            return a
    return None


def can_auto_install_windows():
    return bool(paths.IS_WINDOWS and paths.IS_ESSENTIAL and getattr(sys, "frozen", False))


def check_update(current_version=VERSION, timeout=12):
    if not paths.IS_ESSENTIAL:
        return {"ok": False, "error": "Atualização interna disponível apenas no Lida Essential."}
    try:
        releases = _fetch_releases(timeout=timeout)
    except urllib.error.URLError as e:
        return {"ok": False, "error": f"Sem acesso ao GitHub agora ({e.reason})."}
    except Exception as e:  # noqa: BLE001
        return {"ok": False, "error": f"Não foi possível verificar atualizações: {e}"}

    rel = select_latest_release(releases)
    if not rel:
        return {"ok": True, "current": current_version, "latest": current_version, "hasUpdate": False}

    tag = str(rel.get("tag_name") or "")
    latest = tag.lstrip("vV")
    asset = find_windows_asset(rel) if paths.IS_WINDOWS else None
    notes = str(rel.get("body") or "").strip()[:1200]
    return {
        "ok": True,
        "current": current_version,
        "latest": latest,
        "tag": tag,
        "hasUpdate": is_newer(latest, current_version),
        "notes": notes,
        "releaseUrl": str(rel.get("html_url") or f"https://github.com/{REPO}/releases"),
        "assetName": asset.get("name") if asset else "",
        "assetUrl": asset.get("browser_download_url") if asset else "",
        "assetSize": int(asset.get("size") or 0) if asset else 0,
        "canInstall": bool(can_auto_install_windows() and asset),
        "platform": "windows" if paths.IS_WINDOWS else "linux",
    }


def _safe_extract(zip_path, dest_dir):
    dest = Path(dest_dir).resolve()
    dest.mkdir(parents=True, exist_ok=True)
    with zipfile.ZipFile(zip_path, "r") as zf:
        for member in zf.infolist():
            target = (dest / member.filename).resolve()
            if dest not in target.parents and target != dest:
                raise ValueError(f"Caminho inválido no zip: {member.filename}")
        zf.extractall(dest)
    return dest


def _resolve_stage_root(stage_dir, exe_name):
    if (stage_dir / exe_name).is_file():
        return stage_dir
    for sub in stage_dir.iterdir():
        if sub.is_dir() and (sub / exe_name).is_file():
            return sub
    return None


def _ps_quote(s):
    return "'" + str(s).replace("'", "''") + "'"


def _prepare_work_dir(install_dir):
    """Cria a pasta de download do update dentro do próprio diretório de instalação
    (ou em %LOCALAPPDATA%/LidaEssential/updates se a pasta for somente leitura),
    para que o pacote permaneça acessível caso a instalação falhe."""
    candidates = [Path(install_dir) / UPDATER_DIR_NAME, paths.DATA_DIR / "updates" / UPDATER_DIR_NAME]
    for cand in candidates:
        try:
            if cand.exists():
                shutil.rmtree(cand, ignore_errors=True)
            cand.mkdir(parents=True, exist_ok=True)
            probe = cand / ".write-test"
            probe.write_text("ok", encoding="utf-8")
            probe.unlink(missing_ok=True)
            return cand
        except OSError:
            continue
    raise OSError("Sem permissão de escrita na pasta do aplicativo nem em AppData.")


def build_windows_update_script(pid, stage_dir, install_dir, exe_name, work_dir):
    """Gera o script PowerShell que espera o app (e QtWebEngineProcess) fechar, substitui os binários
    e reabre o Lida Essential. Em caso de falha, preserva `work_dir` com o pacote baixado e grava log."""
    return "\r\n".join(
        [
            "$ErrorActionPreference = 'Stop'",
            f"$targetPid = {int(pid)}",
            f"$stageDir = {_ps_quote(stage_dir)}",
            f"$installDir = {_ps_quote(install_dir)}",
            f"$exeName = {_ps_quote(exe_name)}",
            f"$workDir = {_ps_quote(work_dir)}",
            "$logFile = Join-Path $workDir 'erro-atualizacao.txt'",
            "$deadline = (Get-Date).AddSeconds(25)",
            "while ((Get-Date) -lt $deadline) {",
            "  if (-not (Get-Process -Id $targetPid -ErrorAction SilentlyContinue)) { break }",
            "  Start-Sleep -Milliseconds 300",
            "}",
            "if (Get-Process -Id $targetPid -ErrorAction SilentlyContinue) {",
            "  Stop-Process -Id $targetPid -Force -ErrorAction SilentlyContinue",
            "  Start-Sleep -Milliseconds 800",
            "}",
            "# Encerra processos filhos QtWebEngineProcess desta instalação que ainda seguram DLLs.",
            "try {",
            "  Get-Process -Name 'QtWebEngineProcess' -ErrorAction SilentlyContinue | Where-Object {",
            "    $_.Path -and $_.Path.StartsWith($installDir, [System.StringComparison]::OrdinalIgnoreCase)",
            "  } | Stop-Process -Force -ErrorAction SilentlyContinue",
            "} catch {}",
            "Start-Sleep -Milliseconds 900",
            "$copied = $false",
            "$lastErr = ''",
            "for ($i = 0; $i -lt 6; $i++) {",
            "  try {",
            "    $rc = (Start-Process -FilePath 'robocopy.exe' -ArgumentList @($stageDir, $installDir, '/E', '/IS', '/IT', '/R:3', '/W:1', '/NFL', '/NDL', '/NJH', '/NJS') -Wait -PassThru -WindowStyle Hidden).ExitCode",
            "    if ($rc -ge 0 -and $rc -le 7) {",
            "      $copied = $true",
            "      break",
            "    }",
            "    $lastErr = \"robocopy retornou codigo $rc\"",
            "  } catch {",
            "    $lastErr = $_.Exception.Message",
            "  }",
            "  Start-Sleep -Milliseconds 1000",
            "}",
            "if ($copied) {",
            "  Start-Process -FilePath (Join-Path $installDir $exeName) -WorkingDirectory $installDir",
            "  Start-Sleep -Seconds 2",
            "  Remove-Item -LiteralPath $workDir -Recurse -Force -ErrorAction SilentlyContinue",
            "} else {",
            "  $msg = \"Falha ao instalar a atualizacao em $(Get-Date -Format 'yyyy-MM-dd HH:mm:ss').`r`nMotivo: $lastErr`r`n`r`nOs arquivos baixados foram preservados nesta pasta ($workDir).`r`nFeche o Lida Essential completamente e copie o conteudo de 'stage' por cima de $installDir.\"",
            "  Set-Content -LiteralPath $logFile -Value $msg -Encoding UTF8 -ErrorAction SilentlyContinue",
            "  Start-Process -FilePath 'explorer.exe' -ArgumentList $workDir -ErrorAction SilentlyContinue",
            "}",
            "",
        ]
    )


def apply_windows_update(asset_url, on_quit=None, timeout=180):
    if not can_auto_install_windows():
        return {"ok": False, "error": "A instalação automática só está disponível no executável instalado do Lida Essential no Windows."}
    url = str(asset_url or "").strip()
    if not (url.startswith("https://github.com/") or url.startswith("https://objects.githubusercontent.com/")):
        return {"ok": False, "error": "Endereço de download inválido."}

    exe_path = Path(sys.executable).resolve()
    install_dir = exe_path.parent
    exe_name = exe_path.name
    try:
        work_dir = _prepare_work_dir(install_dir)
    except OSError as e:
        return {"ok": False, "error": str(e)}
    zip_path = work_dir / UPDATER_ZIP_NAME
    stage_dir = work_dir / "stage"

    try:
        req = urllib.request.Request(url, headers={"User-Agent": f"LidaEssential/{VERSION}"})
        with urllib.request.urlopen(req, timeout=timeout) as resp, open(zip_path, "wb") as out:
            while True:
                chunk = resp.read(65536)
                if not chunk:
                    break
                out.write(chunk)
        _safe_extract(zip_path, stage_dir)
        root = _resolve_stage_root(stage_dir, exe_name)
        if not root:
            return {"ok": False, "error": f"O pacote baixado não contém {exe_name}. Os arquivos foram mantidos em {work_dir}."}

        ps1_path = work_dir / "apply-update.ps1"
        ps1_path.write_text(
            build_windows_update_script(os.getpid(), root, install_dir, exe_name, work_dir),
            encoding="utf-8-sig",
        )
        flags = (
            getattr(subprocess, "CREATE_NEW_PROCESS_GROUP", 0)
            | getattr(subprocess, "DETACHED_PROCESS", 0)
            | getattr(subprocess, "CREATE_NO_WINDOW", 0)
        )
        subprocess.Popen(
            ["powershell.exe", "-NoProfile", "-ExecutionPolicy", "Bypass", "-WindowStyle", "Hidden", "-File", str(ps1_path)],
            creationflags=flags,
            close_fds=True,
        )
    except Exception as e:  # noqa: BLE001
        if paths.IS_WINDOWS and hasattr(os, "startfile") and work_dir.exists():
            try:
                os.startfile(str(work_dir))
            except OSError:
                pass
        return {"ok": False, "error": f"Falha ao executar atualização automática ({e}). O pacote {UPDATER_ZIP_NAME} foi mantido em: {work_dir}"}

    if on_quit:
        on_quit()
    return {"ok": True, "installing": True, "workDir": str(work_dir)}
