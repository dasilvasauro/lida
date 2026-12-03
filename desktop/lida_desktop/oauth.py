"""Login com Google e Microsoft no app desktop (Windows e Linux).

Navegadores embutidos (QtWebEngine) são bloqueados pelo Google e podem falhar com SSO da Microsoft.
Então o app faz o fluxo OAuth 2.0 + PKCE para apps nativos: abre o navegador do sistema, recebe o
código em 127.0.0.1 (porta efêmera), troca por id_token / access_token e entrega ao Firebase da página.

Google:
  JSON de cliente OAuth "App para computador" salvo em:
  - Linux:   ~/.config/lida/google-oauth.json (ou ~/.config/lida-essential/google-oauth.json)
  - Windows: %APPDATA%\\Lida\\google-oauth.json (ou %APPDATA%\\LidaEssential\\google-oauth.json)

Microsoft (Lida Essential):
  JSON com {"client_id": "...", "tenant": "common"} (opcional "client_secret") salvo em:
  - Linux:   ~/.config/lida-essential/microsoft-oauth.json
  - Windows: %APPDATA%\\LidaEssential\\microsoft-oauth.json
  No Microsoft Entra ID (Azure Portal), adicione a URI de redirecionamento "http://localhost"
  (ou "http://127.0.0.1") em Autenticação > Aplicativos móveis e de desktop.
"""

import base64
import hashlib
import json
import os
import secrets
import time
import urllib.error
import urllib.parse
import urllib.request
import webbrowser
from http.server import BaseHTTPRequestHandler, HTTPServer

from . import paths

AUTH_URL = "https://accounts.google.com/o/oauth2/v2/auth"
TOKEN_URL = "https://oauth2.googleapis.com/token"

DONE_PAGE = """<!doctype html><meta charset="utf-8"><title>{app}</title>
<body style="font:16px system-ui;background:#0f1217;color:#e8ebf0;display:grid;place-items:center;height:100vh;margin:0">
<div style="text-align:center"><h1 style="font-size:22px">{title}</h1><p style="color:#9aa2b0">{text}</p></div>"""


class LoginError(Exception):
    pass


def _load_json_or_fallback(primary, fallback_name):
    """Procura o arquivo de OAuth na pasta da edição atual e, se faltar, na pasta do Lida padrão."""
    candidates = [primary]
    if paths.IS_ESSENTIAL:
        parent = primary.parent.parent
        alt_dir = parent / ("Lida" if paths.IS_WINDOWS else "lida")
        candidates.append(alt_dir / fallback_name)
    for f in candidates:
        if f.exists():
            return f
    return primary


def load_client():
    f = _load_json_or_fallback(paths.OAUTH_FILE, "google-oauth.json")
    if not f.exists():
        raise LoginError(
            f"Falta o cliente OAuth do Google em {paths.OAUTH_FILE}. Crie um cliente do tipo \"App para computador\" no "
            "projeto do Firebase (Google Cloud Console > Credenciais), baixe o JSON e salve com esse nome."
        )
    try:
        raw = json.loads(f.read_text(encoding="utf-8"))
    except ValueError as e:
        raise LoginError(f"{f} não é um JSON válido: {e}") from e
    c = raw.get("installed") or raw.get("web") or raw
    if not c.get("client_id"):
        raise LoginError(f"{f} não tem client_id.")
    return c["client_id"], c.get("client_secret", "")


def load_microsoft_client():
    f = _load_json_or_fallback(paths.MS_OAUTH_FILE, "microsoft-oauth.json")
    if not f.exists():
        raise LoginError(
            f"Falta o cliente OAuth da Microsoft em {paths.MS_OAUTH_FILE}. Crie um registro de app no "
            "Microsoft Entra ID (Azure) com redirecionamento 'http://localhost' (Aplicativos móveis e de desktop) "
            'e salve {"client_id": "SEU_CLIENT_ID", "tenant": "common"} nesse arquivo.'
        )
    try:
        raw = json.loads(f.read_text(encoding="utf-8"))
    except ValueError as e:
        raise LoginError(f"{f} não é um JSON válido: {e}") from e
    c = raw.get("microsoft") or raw
    if not c.get("client_id"):
        raise LoginError(f"{f} não tem client_id.")
    return c["client_id"], c.get("client_secret", ""), c.get("tenant") or "common"


def _run_pkce_flow(auth_url, token_url, client_id, client_secret, scopes, extra_params=None, timeout=240, host="127.0.0.1"):
    verifier = secrets.token_urlsafe(64)
    challenge = base64.urlsafe_b64encode(hashlib.sha256(verifier.encode()).digest()).rstrip(b"=").decode()
    state = secrets.token_urlsafe(16)
    result = {}

    class Handler(BaseHTTPRequestHandler):
        def log_message(self, *a):
            pass

        def do_GET(self):
            q = urllib.parse.parse_qs(urllib.parse.urlparse(self.path).query)
            if "code" not in q and "error" not in q:
                self.send_response(404)
                self.end_headers()
                return
            result.update({k: v[0] for k, v in q.items()})
            ok = "code" in q and q.get("state", [""])[0] == state
            body = DONE_PAGE.format(
                app=paths.APP_NAME,
                title=f"Pronto! Pode voltar para o {paths.APP_NAME}." if ok else "Não deu certo.",
                text="Esta aba pode ser fechada." if ok else f"Volte ao {paths.APP_NAME} e tente de novo.",
            ).encode("utf-8")
            self.send_response(200)
            self.send_header("Content-Type", "text/html; charset=utf-8")
            self.send_header("Content-Length", str(len(body)))
            self.end_headers()
            self.wfile.write(body)

    srv = HTTPServer(("127.0.0.1", 0), Handler)
    srv.timeout = 2
    redirect = f"http://{host}:{srv.server_address[1]}"
    params = {
        "client_id": client_id,
        "redirect_uri": redirect,
        "response_type": "code",
        "scope": " ".join(scopes),
        "code_challenge": challenge,
        "code_challenge_method": "S256",
        "state": state,
        "prompt": "select_account",
    }
    if extra_params:
        params.update(extra_params)
    url = auth_url + "?" + urllib.parse.urlencode(params)
    webbrowser.open(url)
    deadline = time.monotonic() + timeout
    try:
        while not result:
            if time.monotonic() > deadline:
                raise LoginError("Tempo esgotado esperando o login no navegador (cancelado).")
            srv.handle_request()
    finally:
        srv.server_close()

    if result.get("error"):
        err_code = result["error"]
        if err_code == "access_denied":
            raise LoginError("Login cancelado.")
        desc = result.get("error_description") or err_code
        raise LoginError(f"Login recusado: {desc}")
    if result.get("state") != state:
        raise LoginError("Resposta de autenticação não confere (state). Tente de novo.")

    form = {
        "code": result["code"],
        "client_id": client_id,
        "code_verifier": verifier,
        "redirect_uri": redirect,
        "grant_type": "authorization_code",
    }
    if client_secret:
        form["client_secret"] = client_secret
    data = urllib.parse.urlencode(form).encode("utf-8")
    try:
        req = urllib.request.Request(token_url, data=data, headers={"Content-Type": "application/x-www-form-urlencoded"})
        with urllib.request.urlopen(req, timeout=30) as r:
            return json.loads(r.read())
    except urllib.error.HTTPError as e:
        raise LoginError(f"Falha ao trocar o código pelo token: {e.read().decode(errors='replace')[:300]}") from e
    except OSError as e:
        raise LoginError(f"Sem conexão para concluir o login: {e}") from e


def login(timeout=240):
    client_id, client_secret = load_client()
    tok = _run_pkce_flow(
        AUTH_URL,
        TOKEN_URL,
        client_id,
        client_secret,
        scopes=["openid", "email", "profile"],
        timeout=timeout,
        host="127.0.0.1",
    )
    if not tok.get("id_token"):
        raise LoginError("O Google não devolveu o idToken.")
    return tok["id_token"]


def _save_ms_refresh(refresh_token, tenant):
    if not refresh_token:
        return
    try:
        paths.ensure_dirs()
        tmp = paths.MS_TOKEN_FILE.with_suffix(".tmp")
        tmp.write_text(json.dumps({"refresh_token": refresh_token, "tenant": tenant}), encoding="utf-8")
        os.replace(tmp, paths.MS_TOKEN_FILE)
        if not paths.IS_WINDOWS:
            os.chmod(paths.MS_TOKEN_FILE, 0o600)
    except OSError:
        pass


def login_microsoft(with_calendar=True, timeout=240):
    client_id, client_secret, tenant = load_microsoft_client()
    auth_url = f"https://login.microsoftonline.com/{tenant}/oauth2/v2.0/authorize"
    token_url = f"https://login.microsoftonline.com/{tenant}/oauth2/v2.0/token"
    scopes = ["openid", "profile", "email", "offline_access", "User.Read"]
    if with_calendar:
        scopes.append("Calendars.Read")
    tok = _run_pkce_flow(
        auth_url,
        token_url,
        client_id,
        client_secret,
        scopes=scopes,
        timeout=timeout,
        host="localhost",
    )
    if not tok.get("id_token") and not tok.get("access_token"):
        raise LoginError("A Microsoft não devolveu a credencial.")
    _save_ms_refresh(tok.get("refresh_token"), tenant)
    return {
        "idToken": tok.get("id_token") or "",
        "accessToken": tok.get("access_token") or "",
        "expiresIn": int(tok.get("expires_in") or 3500),
    }


def refresh_microsoft():
    if not paths.MS_TOKEN_FILE.exists():
        raise LoginError("Sem sessão Microsoft salva para renovar o calendário.")
    saved = json.loads(paths.MS_TOKEN_FILE.read_text(encoding="utf-8"))
    refresh_token = saved.get("refresh_token")
    if not refresh_token:
        raise LoginError("Sem refresh_token Microsoft salvo.")
    client_id, client_secret, tenant = load_microsoft_client()
    tenant = saved.get("tenant") or tenant
    token_url = f"https://login.microsoftonline.com/{tenant}/oauth2/v2.0/token"
    form = {
        "client_id": client_id,
        "grant_type": "refresh_token",
        "refresh_token": refresh_token,
        "scope": "openid profile email offline_access User.Read Calendars.Read",
    }
    if client_secret:
        form["client_secret"] = client_secret
    data = urllib.parse.urlencode(form).encode("utf-8")
    try:
        req = urllib.request.Request(token_url, data=data, headers={"Content-Type": "application/x-www-form-urlencoded"})
        with urllib.request.urlopen(req, timeout=30) as r:
            tok = json.loads(r.read())
    except urllib.error.HTTPError as e:
        raise LoginError(f"Falha ao renovar token Microsoft: {e.read().decode(errors='replace')[:250]}") from e
    except OSError as e:
        raise LoginError(f"Sem conexão com a Microsoft: {e}") from e
    if tok.get("refresh_token"):
        _save_ms_refresh(tok["refresh_token"], tenant)
    return {
        "accessToken": tok.get("access_token") or "",
        "expiresIn": int(tok.get("expires_in") or 3500),
    }
