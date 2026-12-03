"""Onde o Lida desktop guarda dados, configurações e arquivos de IPC (Windows e Linux).

Suporta duas edições completamente isoladas:
- 'standard'  (Lida)           — porta 47390, pastas lida / Lida
- 'essential' (Lida Essential) — porta 47391, pastas lida-essential / LidaEssential

Sem dependências do Qt: a CLI importa este módulo e precisa abrir rápido.
"""

import os
import sys
from pathlib import Path

IS_WINDOWS = sys.platform == "win32"

# Detecta edição inicial por variável de ambiente ou nome do executável/script.
def _detect_initial_edition():
    env = (os.environ.get("LIDA_EDITION") or "").strip().lower()
    if env == "essential":
        return "essential"
    prog = Path(sys.argv[0]).stem.lower() if sys.argv else ""
    if "essential" in prog:
        return "essential"
    return "standard"


EDITION = _detect_initial_edition()
IS_ESSENTIAL = EDITION == "essential"
APP_NAME = "Lida Essential" if IS_ESSENTIAL else "Lida"
APP_SLUG = "lida-essential" if IS_ESSENTIAL else "lida"
DEFAULT_SHORTCUT = "Ctrl+Alt+E" if IS_ESSENTIAL else "Ctrl+Alt+L"

HOME = Path.home()
DATA_DIR = Path()
CONFIG_DIR = Path()
CACHE_DIR = Path()
RUNTIME = Path()
WEB_DIR = Path()
PROFILE_DIR = Path()
STATE_FILE = Path()
LAST_FILE = Path()
SOCKET = Path()
IPC_FILE = Path()
OAUTH_FILE = Path()
MS_OAUTH_FILE = Path()
MS_TOKEN_FILE = Path()
P2P_FILE = Path()
AUTOSTART_FILE = Path()
PORT = 47390
P2P_PORT = 47393


def _default_web_dir(data_dir):
    env = os.environ.get("LIDA_WEB_DIR")
    if env:
        return Path(env)
    # PyInstaller onefile/onedir: arquivos web empacotados em _MEIPASS/app
    meipass = getattr(sys, "_MEIPASS", None)
    if meipass:
        cand = Path(meipass) / "app"
        if (cand / "index.html").exists():
            return cand
    installed = data_dir / "app"
    if (installed / "index.html").exists():
        return installed
    # Fallback para rodar direto do repositório (desenvolvimento).
    repo_root = Path(__file__).resolve().parents[2]
    if (repo_root / "index.html").exists():
        return repo_root
    return installed


def configure_edition(edition="standard"):
    """Configura todos os caminhos e a porta para 'standard' ou 'essential'."""
    global EDITION, IS_ESSENTIAL, APP_NAME, APP_SLUG, DEFAULT_SHORTCUT
    global DATA_DIR, CONFIG_DIR, CACHE_DIR, RUNTIME, WEB_DIR, PROFILE_DIR
    global STATE_FILE, LAST_FILE, SOCKET, IPC_FILE
    global OAUTH_FILE, MS_OAUTH_FILE, MS_TOKEN_FILE, P2P_FILE, AUTOSTART_FILE, PORT, P2P_PORT

    EDITION = "essential" if str(edition).lower() == "essential" else "standard"
    IS_ESSENTIAL = EDITION == "essential"
    APP_NAME = "Lida Essential" if IS_ESSENTIAL else "Lida"
    APP_SLUG = "lida-essential" if IS_ESSENTIAL else "lida"
    DEFAULT_SHORTCUT = "Ctrl+Alt+E" if IS_ESSENTIAL else "Ctrl+Alt+L"

    if IS_WINDOWS:
        win_name = "LidaEssential" if IS_ESSENTIAL else "Lida"
        local_app = Path(os.environ.get("LOCALAPPDATA") or (HOME / "AppData" / "Local"))
        roaming_app = Path(os.environ.get("APPDATA") or (HOME / "AppData" / "Roaming"))
        DATA_DIR = local_app / win_name
        CONFIG_DIR = roaming_app / win_name
        CACHE_DIR = DATA_DIR / "Cache"
        RUNTIME = CACHE_DIR
        AUTOSTART_FILE = Path()  # Windows usa Registro (HKCU\Software\Microsoft\Windows\CurrentVersion\Run)
    else:
        xdg_data = Path(os.environ.get("XDG_DATA_HOME") or HOME / ".local/share")
        xdg_config = Path(os.environ.get("XDG_CONFIG_HOME") or HOME / ".config")
        xdg_cache = Path(os.environ.get("XDG_CACHE_HOME") or HOME / ".cache")
        uid_fn = getattr(os, "getuid", lambda: 0)
        RUNTIME = Path(os.environ.get("XDG_RUNTIME_DIR") or f"/tmp/{APP_SLUG}-{uid_fn()}")
        DATA_DIR = xdg_data / APP_SLUG
        CONFIG_DIR = xdg_config / APP_SLUG
        CACHE_DIR = xdg_cache / APP_SLUG
        desktop_id = "io.github.dasilvasauro.lida.essential" if IS_ESSENTIAL else "io.github.dasilvasauro.lida"
        AUTOSTART_FILE = xdg_config / "autostart" / f"{desktop_id}.desktop"

    WEB_DIR = _default_web_dir(DATA_DIR)
    PROFILE_DIR = DATA_DIR / "webengine"
    STATE_FILE = CACHE_DIR / "state.json"
    LAST_FILE = CACHE_DIR / "last.json"
    SOCKET = RUNTIME / f"{APP_SLUG}-desktop.sock"
    IPC_FILE = RUNTIME / f"{APP_SLUG}-ipc.json"
    OAUTH_FILE = CONFIG_DIR / "google-oauth.json"
    MS_OAUTH_FILE = CONFIG_DIR / "microsoft-oauth.json"
    MS_TOKEN_FILE = CONFIG_DIR / "microsoft-token.json"
    P2P_FILE = CONFIG_DIR / "p2p-sync.json"

    # Porta fixa por edição: IndexedDB/origem ficam ligados à porta (47390 Lida, 47391 Essential).
    default_port = 47391 if IS_ESSENTIAL else 47390
    PORT = int(os.environ.get("LIDA_PORT") or default_port)
    P2P_PORT = int(os.environ.get("LIDA_P2P_PORT") or (47392 if IS_ESSENTIAL else 47393))


def ensure_dirs():
    for d in (DATA_DIR, CONFIG_DIR, CACHE_DIR, PROFILE_DIR):
        d.mkdir(parents=True, exist_ok=True)
    if IS_WINDOWS:
        RUNTIME.mkdir(parents=True, exist_ok=True)
    else:
        RUNTIME.mkdir(parents=True, exist_ok=True, mode=0o700)


configure_edition(EDITION)
