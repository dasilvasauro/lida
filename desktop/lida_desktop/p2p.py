"""Sincronização direta (sem nuvem/OAuth) do app desktop: USB (Depuração USB / adb reverse),
Rede Local (Wi-Fi / Tethering USB) e Bluetooth (RFCOMM).

O protocolo é idêntico nos três transportes: troca registros JSON (com HLC campo-a-campo e
tombstones `del: true`) autenticados por um token de pareamento gerado localmente e salvo em
p2p-sync.json.
"""

import json
import os
import secrets
import shutil
import socket
import subprocess
import sys
import threading
import time
from http.server import BaseHTTPRequestHandler, ThreadingHTTPServer
from pathlib import Path

from . import paths

BT_UUID = "7a6b3e10-9c4f-4d8a-b2e1-6c5f8a9d0e11"
PEER_TTL = 22.0  # segundos sem heartbeat para considerar desconectado


def _local_ips():
    """Descobre os endereços IPv4 locais da máquina (Wi-Fi, cabo, tethering USB)."""
    ips = []
    try:
        for info in socket.getaddrinfo(socket.gethostname(), None, socket.AF_INET):
            ip = info[4][0]
            if ip and not ip.startswith("127.") and ip not in ips:
                ips.append(ip)
    except OSError:
        pass
    try:
        with socket.socket(socket.AF_INET, socket.SOCK_DGRAM) as s:
            s.connect(("10.255.255.255", 1))
            ip = s.getsockname()[0]
            if ip and not ip.startswith("127.") and ip not in ips:
                ips.insert(0, ip)
    except OSError:
        pass
    return ips[:6]


def _find_adb():
    """Procura adb / adb.exe no PATH e em pastas comuns do Android SDK."""
    found = shutil.which("adb")
    if found:
        return found
    candidates = []
    if paths.IS_WINDOWS:
        exe_dir = Path(sys.executable).resolve().parent
        local = Path(os.environ.get("LOCALAPPDATA") or (Path.home() / "AppData" / "Local"))
        candidates += [
            exe_dir / "adb.exe",
            paths.DATA_DIR / "adb.exe",
            local / "Android" / "Sdk" / "platform-tools" / "adb.exe",
            Path(r"C:\platform-tools\adb.exe"),
        ]
    else:
        candidates += [
            Path.home() / "Android" / "Sdk" / "platform-tools" / "adb",
            Path("/usr/bin/adb"),
        ]
    for c in candidates:
        if c.is_file():
            return str(c)
    return None


def _run_hidden(cmd, timeout=5):
    kw = {"capture_output": True, "text": True, "timeout": timeout}
    if paths.IS_WINDOWS:
        kw["creationflags"] = getattr(subprocess, "CREATE_NO_WINDOW", 0)
    return subprocess.run(cmd, **kw)


class P2PManager:
    """Gerencia o servidor HTTP P2P (USB/LAN), o watcher `adb reverse` e o servidor Bluetooth RFCOMM."""

    def __init__(self, hub, on_change=None):
        self.hub = hub
        self.on_change = on_change or (lambda: None)
        self.host_name = socket.gethostname() or paths.APP_NAME
        self.port = paths.P2P_PORT
        self.token = self._load_or_create_token()
        self.peers = {}  # device_id -> {name, transport, lastSeen, lastSync}
        self._lock = threading.Lock()
        self._stop = threading.Event()

        self.http_srv = None
        self.http_ok = False
        self.bt_sock = None
        self.bt_available = False
        self.bt_channel = 0
        self.bt_address = ""
        self.bt_error = ""

        self.adb_path = None
        self.usb_devices = []
        self._adb_forwarded = set()

    def _load_or_create_token(self):
        try:
            if paths.P2P_FILE.exists():
                data = json.loads(paths.P2P_FILE.read_text(encoding="utf-8"))
                if data.get("token"):
                    return data["token"]
        except (OSError, ValueError):
            pass
        tok = secrets.token_urlsafe(24)
        self._save_token(tok)
        return tok

    def _save_token(self, tok):
        try:
            paths.ensure_dirs()
            tmp = paths.P2P_FILE.with_suffix(".tmp")
            tmp.write_text(json.dumps({"token": tok, "port": self.port}), encoding="utf-8")
            os.replace(tmp, paths.P2P_FILE)
            if not paths.IS_WINDOWS:
                os.chmod(paths.P2P_FILE, 0o600)
        except OSError:
            pass

    def rotate_token(self):
        self.token = secrets.token_urlsafe(24)
        self._save_token(self.token)
        with self._lock:
            self.peers.clear()
        self.on_change()
        return self.status()

    def start(self):
        try:
            self._start_http()
        except Exception:  # noqa: BLE001
            self.http_ok = False
        threading.Thread(target=self._start_bluetooth, daemon=True).start()
        threading.Thread(target=self._adb_loop, daemon=True).start()

    def stop(self):
        self._stop.set()
        if self.http_srv:
            try:
                self.http_srv.shutdown()
                self.http_srv.server_close()
            except OSError:
                pass
            self.http_srv = None
        if self.bt_sock:
            try:
                self.bt_sock.close()
            except OSError:
                pass
            self.bt_sock = None

    # ------------------------------------------------------------------ Núcleo do protocolo
    def _note_peer(self, device, name, transport, synced=False):
        if not device:
            return
        now = time.time()
        with self._lock:
            prev = self.peers.get(device) or {}
            self.peers[device] = {
                "device": device,
                "name": name or prev.get("name") or "Celular",
                "transport": transport or prev.get("transport") or "lan",
                "lastSeen": now,
                "lastSync": now if synced else prev.get("lastSync", 0),
            }
        self.on_change()

    def handle_message(self, msg, transport="lan"):
        if not isinstance(msg, dict):
            return {"ok": False, "error": "Mensagem inválida."}
        if not secrets.compare_digest(str(msg.get("token") or ""), self.token):
            return {"ok": False, "error": "Token de pareamento inválido.", "code": "bad-token"}
        op = msg.get("op") or "ping"
        device = str(msg.get("device") or "")[:40]
        name = str(msg.get("name") or "Celular")[:60]

        if op == "ping":
            self._note_peer(device, name, transport, synced=False)
            res = self.hub.request("p2p-info", {}, timeout=8.0)
            info = (res.get("data") or {}) if res.get("ok") else {}
            return {
                "ok": True,
                "hostName": self.host_name,
                "edition": paths.EDITION,
                "ready": bool(res.get("ok")),
                "device": info.get("device") or "",
                "maxU": info.get("maxU") or "",
                "count": info.get("count") or 0,
            }

        if op == "sync":
            self._note_peer(device, name, transport, synced=True)
            res = self.hub.request(
                "p2p-sync",
                {
                    "records": msg.get("records") or [],
                    "since": msg.get("since") or "",
                    "device": device,
                    "name": name,
                },
                timeout=30.0,
            )
            if not res.get("ok"):
                return {"ok": False, "error": res.get("error") or "O app ainda não está pronto."}
            data = res.get("data") or {}
            return {
                "ok": True,
                "hostName": self.host_name,
                "edition": paths.EDITION,
                "device": data.get("device") or "",
                "maxU": data.get("maxU") or "",
                "merged": data.get("merged") or 0,
                "records": data.get("records") or [],
            }

        return {"ok": False, "error": f"Operação desconhecida: {op}"}

    def active_peers(self):
        now = time.time()
        out = []
        with self._lock:
            for p in self.peers.values():
                connected = (now - p["lastSeen"]) <= PEER_TTL
                out.append(
                    {
                        "device": p["device"],
                        "name": p["name"],
                        "transport": p["transport"],
                        "connected": connected,
                        "lastSeenMs": int(p["lastSeen"] * 1000),
                        "lastSyncMs": int(p["lastSync"] * 1000) if p["lastSync"] else 0,
                    }
                )
        out.sort(key=lambda x: (not x["connected"], -x["lastSeenMs"]))
        return out

    def status(self):
        ips = _local_ips()
        pair = {
            "v": 1,
            "ed": paths.EDITION,
            "name": self.host_name,
            "token": self.token,
            "port": self.port,
            "hosts": ips,
            "bt": self.bt_address or "",
            "btCh": self.bt_channel or 4,
            "btUuid": BT_UUID,
        }
        return {
            "hostName": self.host_name,
            "edition": paths.EDITION,
            "port": self.port,
            "httpOk": self.http_ok,
            "hosts": ips,
            "adbFound": bool(self.adb_path),
            "usbDevices": list(self.usb_devices),
            "btAvailable": self.bt_available,
            "btChannel": self.bt_channel,
            "btAddress": self.bt_address,
            "btError": self.bt_error,
            "peers": self.active_peers(),
            "pair": pair,
            "pairCode": "LIDA-P2P:" + json.dumps(pair, separators=(",", ":"), ensure_ascii=False),
        }

    # ------------------------------------------------------------------ Servidor HTTP (USB adb + LAN)
    def _start_http(self):
        mgr = self

        class Handler(BaseHTTPRequestHandler):
            server_version = "LidaP2P"

            def log_message(self, *a):
                pass

            def _cors(self):
                self.send_header("Access-Control-Allow-Origin", "*")
                self.send_header("Access-Control-Allow-Methods", "POST, OPTIONS")
                self.send_header("Access-Control-Allow-Headers", "Content-Type, X-Lida-Sync-Token, X-Lida-Transport")

            def _send(self, code, obj):
                body = json.dumps(obj, ensure_ascii=False).encode("utf-8")
                self.send_response(code)
                self._cors()
                self.send_header("Content-Type", "application/json; charset=utf-8")
                self.send_header("Content-Length", str(len(body)))
                self.send_header("Cache-Control", "no-store")
                self.end_headers()
                self.wfile.write(body)

            def do_OPTIONS(self):
                self.send_response(204)
                self._cors()
                self.send_header("Content-Length", "0")
                self.end_headers()

            def do_POST(self):
                path = self.path.split("?", 1)[0]
                if path not in ("/__p2p/ping", "/__p2p/sync"):
                    return self._send(404, {"ok": False, "error": "not-found"})
                n = int(self.headers.get("Content-Length") or 0)
                if n > 25 * 1024 * 1024:
                    return self._send(413, {"ok": False, "error": "payload-too-large"})
                try:
                    body = json.loads(self.rfile.read(n) or b"{}")
                except ValueError:
                    return self._send(400, {"ok": False, "error": "json-invalido"})
                if self.headers.get("X-Lida-Sync-Token") and not body.get("token"):
                    body["token"] = self.headers.get("X-Lida-Sync-Token")
                body["op"] = "sync" if path.endswith("/sync") else "ping"
                tr = self.headers.get("X-Lida-Transport") or ("usb" if self.client_address[0] == "127.0.0.1" else "lan")
                out = mgr.handle_message(body, transport=tr)
                code = 403 if out.get("code") == "bad-token" else 200
                self._send(code, out)

        try:
            srv = ThreadingHTTPServer(("0.0.0.0", self.port), Handler)
            srv.daemon_threads = True
            self.http_srv = srv
            self.http_ok = True
            threading.Thread(target=srv.serve_forever, daemon=True).start()
        except OSError:
            self.http_ok = False

    # ------------------------------------------------------------------ Watcher USB (adb reverse)
    def _adb_loop(self):
        while not self._stop.is_set():
            adb = _find_adb()
            self.adb_path = adb
            if adb:
                try:
                    r = _run_hidden([adb, "devices"], timeout=4)
                    devs = []
                    for line in (r.stdout or "").splitlines()[1:]:
                        parts = line.strip().split()
                        if len(parts) >= 2 and parts[1] == "device":
                            devs.append(parts[0])
                    changed = devs != self.usb_devices
                    self.usb_devices = devs
                    # Mantém `adb reverse` ativo para cada celular conectado por USB.
                    for serial in devs:
                        if serial not in self._adb_forwarded:
                            fw = _run_hidden([adb, "-s", serial, "reverse", f"tcp:{self.port}", f"tcp:{self.port}"], timeout=4)
                            if fw.returncode == 0:
                                self._adb_forwarded.add(serial)
                                changed = True
                    self._adb_forwarded = {s for s in self._adb_forwarded if s in devs}
                    if changed:
                        self.on_change()
                except Exception:  # noqa: BLE001
                    pass
            elif self.usb_devices:
                self.usb_devices = []
                self._adb_forwarded.clear()
                self.on_change()
            self._stop.wait(5.0)

    # ------------------------------------------------------------------ Servidor Bluetooth RFCOMM
    def _start_bluetooth(self):
        if not hasattr(socket, "AF_BLUETOOTH") or not hasattr(socket, "BTPROTO_RFCOMM"):
            self.bt_error = "Python deste sistema não tem suporte a socket Bluetooth RFCOMM."
            return
        bind_addrs = [getattr(socket, "BDADDR_ANY", "00:00:00:00:00:00")]
        if not paths.IS_WINDOWS and "" not in bind_addrs:
            bind_addrs.append("")
        srv = None
        for addr_any in bind_addrs:
            for ch in (4, 5, 6, 7, 0):
                s = None
                try:
                    s = socket.socket(socket.AF_BLUETOOTH, socket.SOCK_STREAM, socket.BTPROTO_RFCOMM)
                    s.bind((addr_any, ch))
                    s.listen(4)
                    srv = s
                    addr, bound_ch = s.getsockname()
                    self.bt_address = str(addr or "")
                    self.bt_channel = int(bound_ch or ch)
                    break
                except Exception as e:  # noqa: BLE001
                    self.bt_error = str(e)
                    if s is not None:
                        try:
                            s.close()
                        except Exception:  # noqa: BLE001
                            pass
            if srv is not None:
                break
        if srv is None:
            return
        self.bt_sock = srv
        self.bt_available = True
        self.bt_error = ""
        self.on_change()
        threading.Thread(target=self._bt_accept_loop, daemon=True).start()

    def _bt_accept_loop(self):
        self.bt_sock.settimeout(2.0)
        while not self._stop.is_set():
            try:
                conn, _addr = self.bt_sock.accept()
            except socket.timeout:
                continue
            except OSError:
                break
            threading.Thread(target=self._bt_client, args=(conn,), daemon=True).start()

    def _bt_client(self, conn):
        try:
            conn.settimeout(25.0)
            f_in = conn.makefile("rb")
            f_out = conn.makefile("wb")
            for raw in f_in:
                raw = raw.strip()
                if not raw:
                    continue
                try:
                    msg = json.loads(raw.decode("utf-8"))
                    out = self.handle_message(msg, transport="bluetooth")
                except Exception as e:  # noqa: BLE001
                    out = {"ok": False, "error": str(e)}
                f_out.write((json.dumps(out, ensure_ascii=False) + "\n").encode("utf-8"))
                f_out.flush()
        except OSError:
            pass
        finally:
            try:
                conn.close()
            except OSError:
                pass
