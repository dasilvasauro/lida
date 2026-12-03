"""IPC local entre a CLI `lida`, novas instâncias do app e o app rodando na bandeja.

- Linux: socket Unix ($XDG_RUNTIME_DIR/lida-desktop.sock) com permissão 0600.
- Windows: servidor TCP local em 127.0.0.1 (porta efêmera) protegido por token aleatório salvo em
  %LOCALAPPDATA%\\Lida\\Cache\\lida-ipc.json.
"""

import json
import os
import secrets
import socket
import socketserver

from . import paths


def _handle_stream(rfile, wfile, hub, expected_token=None):
    for line in rfile:
        line = line.strip()
        if not line:
            continue
        try:
            req = json.loads(line)
            if expected_token and req.get("token") != expected_token:
                out = {"ok": False, "error": "Token IPC inválido.", "code": "auth"}
            else:
                out = hub.request(req.get("cmd", ""), req.get("args") or {}, timeout=float(req.get("timeout") or 20))
        except Exception as e:  # noqa: BLE001
            out = {"ok": False, "error": str(e)}
        wfile.write((json.dumps(out, ensure_ascii=False) + "\n").encode("utf-8"))
        wfile.flush()


def make_ipc_server(hub):
    """Cria o servidor IPC apropriado para a plataforma atual."""
    if paths.IS_WINDOWS or not hasattr(socketserver, "UnixStreamServer"):
        token = secrets.token_urlsafe(24)

        class WinHandler(socketserver.StreamRequestHandler):
            def handle(self):
                _handle_stream(self.rfile, self.wfile, hub, expected_token=token)

        class WinServer(socketserver.ThreadingMixIn, socketserver.TCPServer):
            daemon_threads = True
            allow_reuse_address = True

        srv = WinServer(("127.0.0.1", 0), WinHandler)
        port = srv.server_address[1]
        paths.ensure_dirs()
        tmp = paths.IPC_FILE.with_suffix(".tmp")
        tmp.write_text(json.dumps({"port": port, "token": token, "pid": os.getpid()}), encoding="utf-8")
        os.replace(tmp, paths.IPC_FILE)
        return srv

    sock = paths.SOCKET

    class UnixHandler(socketserver.StreamRequestHandler):
        def handle(self):
            _handle_stream(self.rfile, self.wfile, hub)

    class UnixServer(socketserver.ThreadingMixIn, socketserver.UnixStreamServer):
        daemon_threads = True

    if sock.exists():
        sock.unlink()
    srv = UnixServer(str(sock), UnixHandler)
    os.chmod(sock, 0o600)
    return srv


def cleanup_ipc():
    for f in (paths.SOCKET, paths.IPC_FILE):
        try:
            if f and f.exists():
                f.unlink()
        except OSError:
            pass


def send_ipc(req, timeout=25):
    """Envia um pedido JSON ao app em execução e retorna o dicionário de resposta."""
    if paths.IS_WINDOWS or not hasattr(socket, "AF_UNIX"):
        if not paths.IPC_FILE.exists():
            raise FileNotFoundError(str(paths.IPC_FILE))
        info = json.loads(paths.IPC_FILE.read_text(encoding="utf-8"))
        payload = dict(req, token=info.get("token", ""))
        with socket.create_connection(("127.0.0.1", int(info["port"])), timeout=timeout) as s:
            s.settimeout(timeout)
            s.sendall((json.dumps(payload) + "\n").encode("utf-8"))
            buf = b""
            while not buf.endswith(b"\n"):
                chunk = s.recv(1 << 16)
                if not chunk:
                    break
                buf += chunk
        return json.loads(buf or b"{}")

    with socket.socket(socket.AF_UNIX, socket.SOCK_STREAM) as s:
        s.settimeout(timeout)
        s.connect(str(paths.SOCKET))
        s.sendall((json.dumps(req) + "\n").encode("utf-8"))
        buf = b""
        while not buf.endswith(b"\n"):
            chunk = s.recv(1 << 16)
            if not chunk:
                break
            buf += chunk
    return json.loads(buf or b"{}")
