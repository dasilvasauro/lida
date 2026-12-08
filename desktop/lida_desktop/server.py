"""Servidores locais do app desktop (Windows e Linux).

- HTTP em http://localhost:PORTA: entrega os arquivos do Lida (a mesma versão web) e recebe da
  página o estado (/__desktop/state), as respostas dos comandos (/__desktop/reply), o aviso de
  pronto (/__desktop/ready), o login Google/Microsoft e a configuração do atalho global.
- IPC local (socket Unix no Linux, TCP loopback autenticado no Windows): por onde a CLI `lida`
  e novas instâncias conversam com o app rodando na bandeja.
"""

import json
import mimetypes
import os
import threading
import time
from http.server import BaseHTTPRequestHandler, ThreadingHTTPServer
from pathlib import Path

from . import ipc, paths

mimetypes.add_type("text/javascript", ".js")
mimetypes.add_type("application/manifest+json", ".webmanifest")
mimetypes.add_type("font/woff2", ".woff2")
mimetypes.add_type("audio/wav", ".wav")


def write_state(data):
    """Grava o estado para os widgets (troca atômica: ninguém lê um arquivo pela metade)."""
    paths.CACHE_DIR.mkdir(parents=True, exist_ok=True)
    tmp = paths.STATE_FILE.with_suffix(".tmp")
    tmp.write_text(json.dumps(data, ensure_ascii=False), encoding="utf-8")
    os.replace(tmp, paths.STATE_FILE)


class Hub:
    """Fila de comandos para a página. `run_js(id, cmd, args)` é chamado na thread do Qt."""

    def __init__(self, run_js, on_state, on_python):
        self.run_js = run_js            # emite o sinal que executa o JS na thread do Qt
        self.on_state = on_state        # idem, para menu/bandeja/widget rápido
        self.on_python = on_python      # comandos que o próprio app resolve (mostrar, widget, sair...)
        self.ready = threading.Event()
        self.lock = threading.Lock()
        self.next_id = 1
        self.pending = {}
        self.state = None

    def request(self, cmd, args=None, timeout=20.0):
        local = self.on_python(cmd, args or {})
        if local is not None:
            return local
        if not self.ready.wait(timeout=25):
            return {"ok": False, "error": f"O {paths.APP_NAME} ainda não está pronto: abra a janela (falta entrar ou digitar a senha?).", "code": "not-ready"}
        with self.lock:
            rid = self.next_id
            self.next_id += 1
            ev = threading.Event()
            self.pending[rid] = {"ev": ev, "out": None}
        self.run_js(rid, cmd, args or {})
        if not ev.wait(timeout):
            with self.lock:
                self.pending.pop(rid, None)
            return {"ok": False, "error": f"O {paths.APP_NAME} não respondeu a tempo.", "code": "timeout"}
        with self.lock:
            return self.pending.pop(rid)["out"]

    def reply(self, data):
        rid = data.get("id")
        with self.lock:
            p = self.pending.get(rid)
            if p:
                p["out"] = {k: v for k, v in data.items() if k != "id"}
                p["ev"].set()

    def set_state(self, data):
        self.state = data
        data = dict(data, running=True, pid=os.getpid(), edition=paths.EDITION)
        try:
            write_state(data)
        except OSError:
            pass
        self.on_state(data)


def make_http(hub, token, google_login, ms_login=None, ms_refresh=None, on_shortcut=None, p2p=None, on_update_check=None, on_update_apply=None):
    web = paths.WEB_DIR.resolve()
    root_doc = "/essential.html" if paths.IS_ESSENTIAL and (web / "essential.html").is_file() else "/index.html"

    class Handler(BaseHTTPRequestHandler):
        server_version = "Lida"

        def log_message(self, *a):  # silêncio no terminal
            pass

        def _send(self, code, body=b"", ctype="application/json"):
            self.send_response(code)
            self.send_header("Content-Type", ctype)
            self.send_header("Content-Length", str(len(body)))
            self.send_header("Cache-Control", "no-cache")
            self.end_headers()
            if self.command != "HEAD":
                self.wfile.write(body)

        def do_HEAD(self):
            self.do_GET()

        def do_GET(self):
            path = self.path.split("?", 1)[0].split("#", 1)[0]
            if path.startswith("/__desktop/"):
                return self._send(405, b"{}")
            if path == "/":
                path = root_doc
            target = (web / path.lstrip("/")).resolve()
            if web not in target.parents and target != web or not target.is_file():
                return self._send(404, b"not found", "text/plain")
            ctype = mimetypes.guess_type(target.name)[0] or "application/octet-stream"
            if ctype.startswith("text/") or ctype in ("application/json", "application/manifest+json"):
                ctype += "; charset=utf-8"
            self._send(200, target.read_bytes(), ctype)

        def do_POST(self):
            if not self.path.startswith("/__desktop/"):
                return self._send(404, b"{}")
            if self.headers.get("X-Lida-Token") != token:
                return self._send(403, b'{"error":"token"}')
            n = int(self.headers.get("Content-Length") or 0)
            try:
                data = json.loads(self.rfile.read(n) or b"{}")
            except ValueError:
                return self._send(400, b'{"error":"json"}')
            route = self.path[len("/__desktop/"):]
            out = {"ok": True}
            if route == "state":
                hub.set_state(data)
            elif route == "reply":
                hub.reply(data)
            elif route == "ready":
                hub.ready.set()
            elif route == "google":
                try:
                    out = {"idToken": google_login()}
                except Exception as e:  # noqa: BLE001 - a mensagem vai para a tela de login
                    out = {"error": str(e)}
            elif route == "microsoft" and ms_login:
                try:
                    out = ms_login(bool(data.get("withCalendar", True)))
                except Exception as e:  # noqa: BLE001
                    out = {"error": str(e)}
            elif route == "microsoft-refresh" and ms_refresh:
                try:
                    out = ms_refresh()
                except Exception as e:  # noqa: BLE001
                    out = {"error": str(e)}
            elif route == "shortcut" and on_shortcut:
                try:
                    out = on_shortcut()
                except Exception as e:  # noqa: BLE001
                    out = {"error": str(e)}
            elif route == "p2p-status" and p2p:
                out = p2p.status()
            elif route == "p2p-rotate" and p2p:
                out = p2p.rotate_token()
            elif route == "update-check" and on_update_check:
                try:
                    out = on_update_check()
                except Exception as e:  # noqa: BLE001
                    out = {"ok": False, "error": str(e)}
            elif route == "update-apply" and on_update_apply:
                try:
                    out = on_update_apply(data)
                except Exception as e:  # noqa: BLE001
                    out = {"ok": False, "error": str(e)}
            else:
                return self._send(404, b"{}")
            self._send(200, json.dumps(out).encode("utf-8"))

    srv = ThreadingHTTPServer(("127.0.0.1", paths.PORT), Handler)
    srv.daemon_threads = True
    return srv


def make_socket(hub):
    return ipc.make_ipc_server(hub)


def serve(srv):
    t = threading.Thread(target=srv.serve_forever, daemon=True)
    t.start()
    return t


def mark_stopped():
    """Ao sair, os widgets passam a mostrar que o app está fechado."""
    try:
        data = json.loads(Path(paths.STATE_FILE).read_text(encoding="utf-8"))
    except (OSError, ValueError):
        data = {}
    data.update(running=False, stoppedAt=int(time.time() * 1000))
    try:
        write_state(data)
    except OSError:
        pass
