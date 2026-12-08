"""Lida e Lida Essential para Windows e Linux (Qt/PySide6).

A janela mostra o mesmo Lida da web (QtWebEngine, o Chromium do Qt) servido em http://localhost.
Em volta dele, o que só um app nativo dá:
- widget rápido na bandeja (port do widget KDE `org.lida.foco`), ativável por atalho de teclado
  global personalizável (Win32 RegisterHotKey no Windows; `lida widget` no Linux);
- ícone na bandeja com foco, Pomodoro e fechar a janela sem fechar o app;
- notificações do sistema para os lembretes;
- menu da janela (e menu global do KDE no Linux);
- a CLI `lida` / `lida-essential` (via IPC local) e login Google/Microsoft no navegador do sistema.

Uso: lida-desktop [--essential] [--background] [--widget] [--action ...] [--debug] [--demo]
"""

import argparse
import ctypes
import json
import os
import secrets
import sys
import threading

from . import APP_ID, ESSENTIAL_APP_ID, VERSION, ipc, paths, updater
from .server import Hub, make_http, make_socket, mark_stopped, serve

# Com a janela escondida na bandeja, o Chromium segura os temporizadores (lembretes, Pomodoro).
_FLAGS = "--disable-background-timer-throttling --disable-renderer-backgrounding --disable-backgrounding-occluded-windows"
os.environ["QTWEBENGINE_CHROMIUM_FLAGS"] = (os.environ.get("QTWEBENGINE_CHROMIUM_FLAGS", "") + " " + _FLAGS).strip()

from PySide6.QtCore import QObject, QSettings, Qt, QTimer, QUrl, Signal  # noqa: E402
from PySide6.QtGui import QAction, QActionGroup, QDesktopServices, QIcon, QKeySequence  # noqa: E402
from PySide6.QtWebEngineCore import (  # noqa: E402
    QWebEnginePage,
    QWebEngineProfile,
    QWebEngineScript,
    QWebEngineSettings,
)
from PySide6.QtWebEngineWidgets import QWebEngineView  # noqa: E402
from PySide6.QtWidgets import QApplication, QMainWindow, QMenu, QMessageBox, QSystemTrayIcon  # noqa: E402

from .hotkey import GlobalHotkey, ShortcutDialog  # noqa: E402
from .p2p import P2PManager  # noqa: E402
from .tray_widget import TrayWidget  # noqa: E402

ACTIONS = {
    "nova-tarefa": ("ui", {"action": "new-task"}),
    "pomodoro": ("ui", {"action": "tool", "value": "focus"}),
    "focar": ("ui", {"action": "tool", "value": "pick-focus"}),
    "buscar": ("ui", {"action": "search"}),
    "mente": ("ui", {"action": "tool", "value": "brain"}),
}

_WIN_RUN_KEY = r"Software\Microsoft\Windows\CurrentVersion\Run"


def send_to_running(req):
    """Se já existe uma instância desta edição aberta, entrega o pedido a ela."""
    try:
        ipc.send_ipc(req, timeout=3)
        return True
    except OSError:
        return False


def fmt_left(sec):
    sec = max(0, int(sec))
    h, r = divmod(sec, 3600)
    m, s = divmod(r, 60)
    return f"{h}:{m:02d}:{s:02d}" if h else f"{m:02d}:{s:02d}"


def _win_autostart_name():
    return "LidaEssential" if paths.IS_ESSENTIAL else "Lida"


def _win_autostart_exists():
    if not paths.IS_WINDOWS:
        return paths.AUTOSTART_FILE.exists()
    try:
        import winreg

        with winreg.OpenKey(winreg.HKEY_CURRENT_USER, _WIN_RUN_KEY, 0, winreg.KEY_READ) as k:
            winreg.QueryValueEx(k, _win_autostart_name())
            return True
    except OSError:
        return False


def _win_autostart_command():
    if getattr(sys, "frozen", False):
        return f'"{sys.executable}" --background'
    pyw = sys.executable.replace("python.exe", "pythonw.exe")
    if not os.path.exists(pyw):
        pyw = sys.executable
    launcher = paths.DATA_DIR / "launch.pyw"
    if launcher.exists():
        return f'"{pyw}" "{launcher}" --background'
    extra = " --essential" if paths.IS_ESSENTIAL else ""
    return f'"{pyw}" -m lida_desktop.app --background{extra}'


class Bridge(QObject):
    exec_js = Signal(int, str, str)
    state = Signal(str)
    show = Signal(str)
    widget = Signal(str)
    shortcut_req = Signal(object)
    bridge_p2p = Signal()
    quit = Signal()
    shot = Signal(str, int, int)


class Page(QWebEnginePage):
    """Links para fora do Lida abrem no navegador do sistema."""

    def acceptNavigationRequest(self, url, nav_type, is_main):
        if url.scheme() in ("http", "https") and url.host() not in ("localhost", "127.0.0.1"):
            QDesktopServices.openUrl(url)
            return False
        return super().acceptNavigationRequest(url, nav_type, is_main)

    def createWindow(self, _type):
        # target=_blank / window.open: página descartável que só repassa o endereço ao navegador.
        page = Page(self.profile(), self)
        page.urlChanged.connect(lambda u: (QDesktopServices.openUrl(u), page.deleteLater()))
        return page


class View(QWebEngineView):
    """Menu de contexto só onde faz sentido (campos de texto e texto selecionado)."""

    def contextMenuEvent(self, event):
        req = self.lastContextMenuRequest()
        if req and (req.isContentEditable() or req.selectedText()):
            self.createStandardContextMenu().popup(event.globalPos())


class Window(QMainWindow):
    def __init__(self, app, background=False, debug=False, demo=False):
        super().__init__()
        self.app = app
        self.debug = debug
        self.essential = paths.IS_ESSENTIAL
        self.app_name = paths.APP_NAME
        self.app_id = ESSENTIAL_APP_ID if self.essential else APP_ID
        self.settings = QSettings("Lida", "essential-desktop" if self.essential else "desktop")
        self.state = {}
        self.token = secrets.token_urlsafe(24)
        self.setWindowTitle(self.app_name)
        self.setMinimumSize(380, 560)
        self.resize(1280, 820)
        geo = self.settings.value("geometry")
        if geo is not None:
            self.restoreGeometry(geo)

        # Atalho global personalizável para o widget rápido da bandeja.
        self.hotkey = GlobalHotkey(app, hotkey_id=0x4C45 if self.essential else 0x4C44, parent=self)
        self.hotkey.triggered.connect(self.toggle_widget)
        saved_sc = self.settings.value("widgetShortcut", paths.DEFAULT_SHORTCUT, type=str)
        ok_hk, canonical_hk, _ = self.hotkey.register(saved_sc)
        self.shortcut_str = canonical_hk if ok_hk else saved_sc

        self.bridge = Bridge()
        self.bridge.exec_js.connect(self._exec_js)
        self.bridge.state.connect(self._on_state)
        self.bridge.show.connect(self.show_window)
        self.bridge.widget.connect(self._on_widget_cmd)
        self.bridge.shortcut_req.connect(self._on_shortcut_req)
        self.bridge.bridge_p2p.connect(self._push_p2p_status)
        self.bridge.quit.connect(self.quit)
        self.bridge.shot.connect(lambda p, w, h: (self.resize(w, h), QTimer.singleShot(900, lambda: self.grab().save(p))))

        # Perfil persistente: os dados (IndexedDB, sessão do Firebase) ficam isolados por edição.
        self.profile = QWebEngineProfile(paths.APP_SLUG, self)
        self.profile.setPersistentStoragePath(str(paths.PROFILE_DIR / "storage"))
        self.profile.setCachePath(str(paths.PROFILE_DIR / "cache"))
        self.profile.setPersistentCookiesPolicy(QWebEngineProfile.PersistentCookiesPolicy.ForcePersistentCookies)
        self.profile.setNotificationPresenter(self._notify)
        script = QWebEngineScript()
        script.setName("lida-desktop")
        desk_meta = {
            "token": self.token,
            "version": VERSION,
            "platform": "windows" if paths.IS_WINDOWS else "linux",
            "edition": paths.EDITION,
            "shortcut": self.shortcut_str,
        }
        src = f"window.__LIDA_DESKTOP__ = {json.dumps(desk_meta)};"
        if self.essential:
            src += "window.__LIDA_EDITION__ = 'essential';"
        if demo:
            demo_key = "lida.essential.demo" if self.essential else "lida.demo"
            src += f"try{{localStorage.setItem({json.dumps(demo_key)},'1')}}catch(e){{}}"
        script.setSourceCode(src)
        script.setInjectionPoint(QWebEngineScript.InjectionPoint.DocumentCreation)
        script.setWorldId(QWebEngineScript.ScriptWorldId.MainWorld)
        script.setRunsOnSubFrames(False)
        self.profile.scripts().insert(script)

        self.view = View(self)
        self.page = Page(self.profile, self.view)
        s = self.page.settings()
        s.setAttribute(QWebEngineSettings.WebAttribute.LocalStorageEnabled, True)
        s.setAttribute(QWebEngineSettings.WebAttribute.ScrollAnimatorEnabled, True)
        s.setAttribute(QWebEngineSettings.WebAttribute.PlaybackRequiresUserGesture, False)
        if hasattr(self.page, "permissionRequested"):  # Qt 6.8+
            self.page.permissionRequested.connect(self._permission)
        else:
            self.page.featurePermissionRequested.connect(self._feature_permission)
        self.view.setPage(self.page)
        self.page.loadStarted.connect(lambda: self.hub.ready.clear())
        self.setCentralWidget(self.view)

        self.hub = Hub(
            run_js=lambda rid, cmd, args: self.bridge.exec_js.emit(rid, cmd, json.dumps(args)),
            on_state=lambda data: self.bridge.state.emit(json.dumps(data)),
            on_python=self._python_cmd,
        )
        self.p2p = P2PManager(self.hub, on_change=self.bridge.bridge_p2p.emit)
        try:
            self.http = make_http(
                self.hub,
                self.token,
                self._google_login,
                ms_login=self._microsoft_login,
                ms_refresh=self._microsoft_refresh,
                on_shortcut=self._shortcut_from_web,
                p2p=self.p2p,
                on_update_check=updater.check_update if self.essential else None,
                on_update_apply=self._apply_update if self.essential else None,
            )
        except OSError as e:
            QMessageBox.critical(None, self.app_name, f"A porta {paths.PORT} já está em uso ({e}). Feche o outro programa ou defina LIDA_PORT.")
            sys.exit(1)
        serve(self.http)
        self.sock = make_socket(self.hub)
        serve(self.sock)
        try:
            self.p2p.start()
        except Exception:  # noqa: BLE001
            pass

        self._build_menus()
        self._build_tray()
        self.widget = TrayWidget(self.hub, self.tray, lambda: self.shortcut_str)
        self.widget.open_main.connect(self.show_window)
        self.widget.edit_shortcut.connect(self.configure_shortcut)

        self.tick = QTimer(self)
        self.tick.timeout.connect(self._tick)
        self.tick.start(1000)

        self.view.load(QUrl(f"http://localhost:{paths.PORT}/"))
        if not background:
            self.show()

    # ---------- Comandos ----------
    def _python_cmd(self, cmd, args):
        """Comandos que o app resolve sem a página. Roda numa thread do servidor."""
        if cmd == "app":
            return {"ok": True, "data": {"running": True, "ready": self.hub.ready.is_set(), "version": VERSION, "edition": paths.EDITION, "pid": os.getpid()}}
        if cmd == "show":
            self.bridge.show.emit(args.get("route") or "")
            return {"ok": True, "data": {"shown": True}}
        if cmd == "widget":
            self.bridge.widget.emit(args.get("action") or "toggle")
            return {"ok": True, "data": {"widget": True}}
        if cmd == "shot" and self.debug:
            self.bridge.shot.emit(args.get("path") or str(paths.CACHE_DIR / "lida.png"), int(args.get("w") or 1280), int(args.get("h") or 820))
            return {"ok": True, "data": {"path": args.get("path")}}
        if cmd == "quit":
            self.bridge.quit.emit()
            return {"ok": True, "data": {"quit": True}}
        return None

    def _exec_js(self, rid, cmd, args_json):
        self.page.runJavaScript(f"window.lidaDesktop ? window.lidaDesktop.exec({rid}, {json.dumps(cmd)}, {args_json}) : null")

    def ui(self, action, value=None):
        self._exec_js(0, "ui", json.dumps({"action": action, "value": value}))

    def _google_login(self):
        from .oauth import login

        return login()

    def _microsoft_login(self, with_calendar=True):
        from .oauth import login_microsoft

        return login_microsoft(with_calendar=with_calendar)

    def _microsoft_refresh(self):
        from .oauth import refresh_microsoft

        return refresh_microsoft()

    def _shortcut_from_web(self):
        """Chamado da thread HTTP quando o usuário clica em personalizar atalho em Ajustes."""
        box = {"ev": threading.Event(), "out": {"shortcut": self.shortcut_str}}
        self.bridge.shortcut_req.emit(box)
        box["ev"].wait(timeout=120)
        return box["out"]

    def _on_shortcut_req(self, box):
        try:
            self.configure_shortcut()
            box["out"] = {"shortcut": self.shortcut_str}
        finally:
            box["ev"].set()

    def _push_p2p_status(self):
        if hasattr(self, "p2p"):
            st = self.p2p.status()
            self.page.runJavaScript(
                f"window.dispatchEvent(new CustomEvent('lida-p2p-host', {{ detail: {json.dumps(st, ensure_ascii=False)} }}));"
            )

    # ---------- Widget rápido na bandeja + atalho global ----------
    def _on_widget_cmd(self, action):
        if action == "show":
            self.widget.open_popup()
        elif action == "hide":
            self.widget.hide()
        else:
            self.widget.toggle_popup()

    def toggle_widget(self):
        self.widget.toggle_popup()

    def configure_shortcut(self):
        dlg = ShortcutDialog(self.shortcut_str, self if self.isVisible() else None)
        if dlg.exec() != ShortcutDialog.DialogCode.Accepted:
            return
        new_sc = dlg.selected
        ok, canonical, err_msg = self.hotkey.register(new_sc)
        if not ok:
            # Re-registra o atalho anterior caso o novo esteja ocupado.
            if self.shortcut_str:
                self.hotkey.register(self.shortcut_str)
            QMessageBox.warning(self if self.isVisible() else None, self.app_name, err_msg or "Não foi possível registrar este atalho.")
            return
        self.shortcut_str = canonical
        self.settings.setValue("widgetShortcut", canonical)
        self._update_shortcut_labels()
        self.page.runJavaScript(f"if(window.__LIDA_DESKTOP__) window.__LIDA_DESKTOP__.shortcut = {json.dumps(canonical)};")

    def _update_shortcut_labels(self):
        sc_txt = f" ({self.shortcut_str})" if self.shortcut_str else ""
        if hasattr(self, "a_widget"):
            self.a_widget.setText(f"Widget rápido{sc_txt}")
        if hasattr(self, "t_widget"):
            self.t_widget.setText(f"Widget rápido{sc_txt}")

    # ---------- Notificações (lembretes da página) ----------
    def _notify(self, notification):
        self._last_notification = notification
        self.tray.showMessage(notification.title(), notification.message(), self.windowIcon(), 9000)
        notification.show()

    def _permission(self, permission):
        permission.grant()

    def _feature_permission(self, origin, feature):
        self.page.setFeaturePermission(origin, feature, QWebEnginePage.PermissionPolicy.PermissionGrantedByUser)

    # ---------- Janela ----------
    def show_window(self, route=""):
        self.show()
        self.setWindowState((self.windowState() & ~Qt.WindowState.WindowMinimized) | Qt.WindowState.WindowActive)
        self.raise_()
        self.activateWindow()
        if route:
            self.ui("nav", route)

    def toggle_window(self):
        if self.isVisible() and self.isActiveWindow():
            self.hide()
        else:
            self.show_window()

    def closeEvent(self, event):
        self.settings.setValue("geometry", self.saveGeometry())
        if self.settings.value("closeToTray", True, type=bool) and QSystemTrayIcon.isSystemTrayAvailable():
            event.ignore()
            self.hide()
        else:
            event.accept()
            self.quit()

    def _apply_update(self, data):
        url = (data or {}).get("assetUrl") or ""
        return updater.apply_windows_update(url, on_quit=lambda: threading.Timer(0.45, self.bridge.quit.emit).start())

    def quit(self):
        self.settings.setValue("geometry", self.saveGeometry())
        self.hotkey.dispose()
        if hasattr(self, "p2p"):
            self.p2p.stop()
        if hasattr(self, "widget"):
            self.widget.hide()
        mark_stopped()
        for srv in (getattr(self, "http", None), getattr(self, "sock", None)):
            if srv:
                srv.shutdown()
                srv.server_close()
        ipc.cleanup_ipc()
        self.tray.hide()
        self.app.quit()

    # ---------- Menu ----------
    def _act(self, menu, text, fn, shortcut=None, checkable=False):
        a = QAction(text, self)
        if shortcut:
            a.setShortcut(QKeySequence(shortcut))
        a.setCheckable(checkable)
        a.triggered.connect(fn)
        menu.addAction(a)
        return a

    def _build_menus(self):
        mb = self.menuBar()
        m = mb.addMenu(f"&{self.app_name}")
        self._act(m, "Nova tarefa", lambda: self.ui("new-task"), "Ctrl+N")
        self.a_widget = self._act(m, "Widget rápido", self.toggle_widget)
        self._act(m, "Buscar", lambda: self.ui("search"), "Ctrl+K")
        self._act(m, "Esvaziar a mente", lambda: self.ui("tool", "brain"), "Ctrl+B")
        m.addSeparator()
        self._act(m, "Ajustes", lambda: self.ui("nav", "ajustes"), "Ctrl+,")
        self._act(m, "Atalho do widget rápido…", self.configure_shortcut)
        m.addSeparator()
        self._act(m, "Fechar janela", self.close, "Ctrl+W")
        self._act(m, f"Sair do {self.app_name}", self.quit, "Ctrl+Q")

        v = mb.addMenu("&Exibir")
        routes = [("hoje", "Hoje / Painel"), ("planejar", "Planejar"), ("habitos", "Hábitos"), ("eu", "Eu")]
        if not self.essential:
            routes.insert(3, ("loja", "Loja"))
        for i, (route, label) in enumerate(routes, 1):
            self._act(v, label, lambda _=False, r=route: self.ui("nav", r), f"Ctrl+{i}")
        v.addSeparator()
        self.m_theme = v.addMenu("Tema")
        self.m_font = v.addMenu("Fonte")
        self.m_size = v.addMenu("Tamanho")
        self.g_theme = QActionGroup(self)
        self.g_font = QActionGroup(self)
        self.g_size = QActionGroup(self)
        self.a_showdone = self._act(v, "Mostrar concluídas em Hoje", lambda on: self.ui("showDone", on), checkable=True)
        v.addSeparator()
        self._act(v, "Tela cheia", lambda: self.showNormal() if self.isFullScreen() else self.showFullScreen(), "F11")
        if self.debug:
            self._act(v, "Recarregar", lambda: self.view.reload(), "Ctrl+R")
            self._act(v, "Ferramentas do desenvolvedor", self._devtools, "F12")

        f = mb.addMenu("&Foco")
        self.a_pick = self._act(f, "Focar numa tarefa…", lambda: (self.show_window(), self.ui("tool", "pick-focus")), "Ctrl+Shift+F")
        self.a_stopfocus = self._act(f, "Parar foco", lambda: self._exec_js(0, "focus", json.dumps({"action": "stop"})))
        self.a_donefocus = self._act(f, "Concluir a tarefa em foco", lambda: self._exec_js(0, "focus", json.dumps({"action": "done"})), "Ctrl+Shift+D")
        f.addSeparator()
        self.a_pomo = self._act(f, "Iniciar Pomodoro", lambda: self._exec_js(0, "pomo", json.dumps({"action": "toggle"})), "Ctrl+P")
        self._act(f, "Reiniciar Pomodoro", lambda: self._exec_js(0, "pomo", json.dumps({"action": "reset"})))
        self._act(f, "Pular para a pausa / foco", lambda: self._exec_js(0, "pomo", json.dumps({"action": "skip"})))
        self._act(f, "Abrir o Pomodoro", lambda: (self.show_window(), self.ui("tool", "focus")))

        s = mb.addMenu("&Ajustes")
        self.a_sound = self._act(s, "Sons", lambda on: self.ui("sound", on), checkable=True)
        self.m_soundpack = s.addMenu("Conjunto de sons")
        self.g_soundpack = QActionGroup(self)
        self.a_punish = None
        if not self.essential:
            self.a_punish = self._act(s, "Punições por tarefa vencida", lambda on: self.ui("punish", on), checkable=True)
        n = s.addMenu("Lembretes")
        self.a_notify = {}
        for key, label in [
            ("on", "Lembretes ligados"),
            ("tasks", "Tarefas com horário"),
            ("habits", "Hábitos pendentes"),
            ("morning", "Resumo da manhã"),
            ("daily", "Fechamento do dia"),
            ("water", "Água"),
            ("inApp", "Aviso com o app aberto"),
        ]:
            self.a_notify[key] = self._act(n, label, lambda on, k=key: self.ui("notify", {k: on}), checkable=True)
        s.addSeparator()
        self.a_tray = self._act(s, "Fechar para a bandeja", lambda on: self.settings.setValue("closeToTray", on), checkable=True)
        self.a_tray.setChecked(self.settings.value("closeToTray", True, type=bool))
        self.a_autostart = self._act(s, "Abrir com o sistema (na bandeja)", self._set_autostart, checkable=True)
        self.a_autostart.setChecked(_win_autostart_exists())

        h = mb.addMenu("Aj&uda")
        self._act(h, "Comandos do terminal (lida --help)", self._cli_help)
        plat = "Windows" if paths.IS_WINDOWS else "Linux"
        desc = "Tarefas, hábitos e foco, sem distrações." if self.essential else "Tarefas e hábitos, com jogo."
        self._act(h, f"Sobre o {self.app_name}", lambda: QMessageBox.about(self, self.app_name, f"<b>{self.app_name} {VERSION}</b><br>{desc}<br>App {plat} em Qt/PySide6."))
        self._update_shortcut_labels()

    def _devtools(self):
        self._dev = QWebEngineView()
        self.page.setDevToolsPage(self._dev.page())
        self._dev.resize(1000, 700)
        self._dev.show()

    def _cli_help(self):
        prog = "lida-essential" if self.essential else "lida"
        QMessageBox.information(
            self,
            f"{self.app_name} no terminal",
            f"{prog}                      resumo do dia e modo interativo\n"
            f"{prog} widget               abre ou fecha o widget rápido na bandeja\n"
            f"{prog} ls [hoje|entrada|atrasadas|proximos|tudo]\n"
            f"{prog} add \"comprar pão amanhã 8h p1 #casa\"\n"
            f"{prog} done 2               (número da última lista, título ou parte dele)\n"
            f"{prog} foco \"relatório\"     põe em foco; {prog} foco abre a tela de foco\n"
            f"{prog} pomo start|pause|reset|skip\n"
            f"{prog} habito ler · {prog} agua copo · {prog} ipl\n\n"
            f"Tudo aceita --json. Veja {prog} --help.",
        )

    def _set_autostart(self, on):
        if paths.IS_WINDOWS:
            try:
                import winreg

                with winreg.OpenKey(winreg.HKEY_CURRENT_USER, _WIN_RUN_KEY, 0, winreg.KEY_SET_VALUE) as k:
                    if on:
                        winreg.SetValueEx(k, _win_autostart_name(), 0, winreg.REG_SZ, _win_autostart_command())
                    else:
                        try:
                            winreg.DeleteValue(k, _win_autostart_name())
                        except FileNotFoundError:
                            pass
            except OSError as e:
                QMessageBox.warning(self, self.app_name, f"Não foi possível alterar a inicialização automática: {e}")
            return
        f = paths.AUTOSTART_FILE
        if on:
            f.parent.mkdir(parents=True, exist_ok=True)
            bin_name = "lida-essential-desktop" if self.essential else "lida-desktop"
            f.write_text(
                f"[Desktop Entry]\nType=Application\nName={self.app_name}\nExec={bin_name} --background\nIcon={self.app_id}\n"
                "X-GNOME-Autostart-enabled=true\nX-KDE-autostart-after=panel\n",
                encoding="utf-8",
            )
        elif f.exists():
            f.unlink()

    def _fill_group(self, menu, group, items, current, action):
        if [a.data() for a in menu.actions()] != [it["id"] for it in items]:
            menu.clear()
            for it in items:
                a = QAction(it["name"], self)
                a.setData(it["id"])
                a.setCheckable(True)
                a.triggered.connect(lambda _=False, i=it["id"]: self.ui(action, i))
                group.addAction(a)
                menu.addAction(a)
        for a, it in zip(menu.actions(), items):
            a.setChecked(it["id"] == current)
            a.setEnabled(not it.get("locked"))
            a.setText(it["name"] + ("  🔒" if it.get("locked") else ""))

    def _on_state(self, raw):
        st = json.loads(raw)
        self.state = st
        ui = st.get("ui") or {}
        self._fill_group(self.m_theme, self.g_theme, ui.get("themes", []), ui.get("theme"), "theme")
        self._fill_group(self.m_font, self.g_font, ui.get("fonts", []), ui.get("font"), "font")
        self._fill_group(self.m_size, self.g_size, ui.get("sizes", []), ui.get("size"), "size")
        self._fill_group(self.m_soundpack, self.g_soundpack, ui.get("soundPacks", []), ui.get("soundPack"), "soundPack")
        self.a_sound.setChecked(bool(ui.get("sound")))
        if self.a_punish is not None:
            self.a_punish.setChecked(bool(ui.get("punish")))
        self.a_showdone.setChecked(bool(ui.get("showDone")))
        for k, a in self.a_notify.items():
            a.setChecked(bool((ui.get("notify") or {}).get(k)))
            if k != "on":
                a.setEnabled(bool((ui.get("notify") or {}).get("on")))
        if hasattr(self, "widget"):
            self.widget.update_state(st)
        self._tick()

    # ---------- Bandeja ----------
    def _tray_icon(self):
        icon = QIcon() if paths.IS_WINDOWS else QIcon.fromTheme(self.app_id + "-tray")
        if icon.isNull():
            icon = QIcon()
            if paths.IS_WINDOWS or self.essential:
                ico = paths.WEB_DIR / "icons" / ("essential.ico" if self.essential else "favicon.ico")
                if ico.exists():
                    icon.addFile(str(ico))
                p192 = paths.WEB_DIR / "icons" / ("essential-192x192.png" if self.essential else "pwa-192x192.png")
                if p192.exists():
                    icon.addFile(str(p192))
            else:
                for s in (22, 44, 64):
                    f = paths.WEB_DIR / "icons" / f"tray-{s}.png"
                    if f.exists():
                        icon.addFile(str(f))
        return icon if not icon.isNull() else self.windowIcon()

    def _build_tray(self):
        self.tray = QSystemTrayIcon(self._tray_icon(), self)
        self.tray.setToolTip(self.app_name)
        menu = QMenu()
        self.t_widget = menu.addAction("Widget rápido", self.toggle_widget)
        menu.addAction(f"Abrir o {self.app_name}", self.show_window)
        menu.addAction("Nova tarefa na janela", lambda: (self.show_window(), self.ui("new-task")))
        menu.addSeparator()
        self.t_focus = menu.addAction("Focar numa tarefa…", lambda: (self.show_window(), self.ui("tool", "pick-focus")))
        self.t_stop = menu.addAction("Parar foco", lambda: self._exec_js(0, "focus", json.dumps({"action": "stop"})))
        self.t_pomo = menu.addAction("Iniciar Pomodoro", lambda: self._exec_js(0, "pomo", json.dumps({"action": "toggle"})))
        menu.addSeparator()
        menu.addAction("Atalho do widget rápido…", self.configure_shortcut)
        menu.addAction(f"Sair do {self.app_name}", self.quit)
        self.tray.setContextMenu(menu)
        self._tray_menu = menu
        # Clique esquerdo na bandeja abre/fecha o widget rápido; clique duplo abre a janela completa.
        self.tray.activated.connect(self._on_tray_activated)
        self.tray.messageClicked.connect(self.show_window)
        if QSystemTrayIcon.isSystemTrayAvailable():
            self.tray.show()
        self._update_shortcut_labels()

    def _on_tray_activated(self, reason):
        if reason == QSystemTrayIcon.ActivationReason.Trigger:
            self.toggle_widget()
        elif reason == QSystemTrayIcon.ActivationReason.DoubleClick:
            self.widget.hide()
            self.show_window()

    def _tick(self):
        """Uma vez por segundo: tempo do foco/Pomodoro na bandeja e nos itens do menu."""
        import time

        st = self.state or {}
        f = st.get("focus") or {}
        task = f.get("task")
        pomo = f.get("pomo") or {}
        now = time.time() * 1000
        running = bool(pomo.get("running"))
        left = (pomo.get("endsAt", 0) - now) / 1000 if running else pomo.get("leftSec", 0)
        timer = f.get("timer")
        parts = [self.app_name]
        if task:
            parts.append(f"Em foco: {task['title']}")
        if timer:
            tl = (timer["endsAt"] - now) / 1000 if timer.get("running") and timer.get("endsAt") else timer.get("leftSec", 0)
            parts.append(f"Modo foco {fmt_left(tl)}")
        elif running or pomo.get("active"):
            parts.append(f"Pomodoro {'· ' if running else '(parado) · '}{fmt_left(left)}")
        g = st.get("glance") or {}
        t = g.get("tasks") or {}
        if t:
            parts.append(f"Hoje: {t.get('done', 0)} de {t.get('total', 0)} tarefas")
        if self.shortcut_str:
            parts.append(f"Widget rápido: {self.shortcut_str}")
        if hasattr(self, "p2p"):
            connected = [p for p in self.p2p.active_peers() if p.get("connected")]
            if connected:
                tr_map = {"usb": "USB", "bluetooth": "Bluetooth", "lan": "Rede local"}
                p0 = connected[0]
                parts.append(f"Conectado: {p0['name']} ({tr_map.get(p0['transport'], p0['transport'])})")
        self.tray.setToolTip("\n".join(parts))
        title = self.app_name
        if running:
            title = f"{fmt_left(left)} · {self.app_name}"
        self.setWindowTitle(title)
        label = "Pausar Pomodoro" if running else ("Continuar Pomodoro" if pomo.get("active") else "Iniciar Pomodoro")
        self.a_pomo.setText(label)
        self.t_pomo.setText(label)
        self.a_stopfocus.setEnabled(bool(task))
        self.a_donefocus.setEnabled(bool(task))
        self.t_stop.setEnabled(bool(task))


def main(force_edition=None):
    ap = argparse.ArgumentParser(prog="lida-desktop", description="Lida / Lida Essential (Windows e Linux)")
    ap.add_argument("--essential", action="store_true", help="abre o Lida Essential (sem gamificação, base separada)")
    ap.add_argument("--background", action="store_true", help="abre só na bandeja (sem janela)")
    ap.add_argument("--widget", action="store_true", help="abre ou alterna o widget rápido na bandeja")
    ap.add_argument("--action", choices=sorted(ACTIONS), help="abre direto numa ação")
    ap.add_argument("--debug", action="store_true", help="menu de desenvolvedor (recarregar, DevTools)")
    ap.add_argument("--demo", action="store_true", help="abre o modo demo (dados de exemplo)")
    args = ap.parse_args()

    if force_edition:
        paths.configure_edition(force_edition)
    elif args.essential:
        paths.configure_edition("essential")

    paths.ensure_dirs()

    # Já está aberto? Entrega o comando à instância em execução e sai.
    if args.widget:
        if send_to_running({"cmd": "widget", "args": {"action": "toggle"}}):
            return
    elif send_to_running({"cmd": "show"} if not args.background else {"cmd": "app"}):
        if args.action:
            cmd, a = ACTIONS[args.action]
            send_to_running({"cmd": cmd, "args": a})
        return

    if not (paths.WEB_DIR / "index.html").exists():
        print(f"Arquivos do {paths.APP_NAME} não encontrados em {paths.WEB_DIR}.", file=sys.stderr)
        sys.exit(1)

    app_id = ESSENTIAL_APP_ID if paths.IS_ESSENTIAL else APP_ID
    if paths.IS_WINDOWS:
        try:
            ctypes.windll.shell32.SetCurrentProcessExplicitAppUserModelID(app_id)
        except Exception:  # noqa: BLE001
            pass

    QApplication.setApplicationName(paths.APP_NAME)
    QApplication.setOrganizationName("Lida")
    QApplication.setApplicationVersion(VERSION)
    QApplication.setDesktopFileName(app_id)
    app = QApplication(sys.argv)
    app.setQuitOnLastWindowClosed(False)
    icon = QIcon() if paths.IS_WINDOWS else QIcon.fromTheme(app_id)
    if icon.isNull():
        ico = paths.WEB_DIR / "icons" / ("essential.ico" if paths.IS_ESSENTIAL else "favicon.ico")
        png = paths.WEB_DIR / "icons" / ("essential-512x512.png" if paths.IS_ESSENTIAL else "pwa-512x512.png")
        icon = QIcon(str(ico if paths.IS_WINDOWS and ico.exists() else png))
    app.setWindowIcon(icon)
    try:
        win = Window(app, background=args.background or args.widget, debug=args.debug, demo=args.demo)
    except Exception as e:  # noqa: BLE001
        import traceback

        tb = traceback.format_exc()
        try:
            (paths.DATA_DIR / "crash.log").write_text(tb, encoding="utf-8")
        except OSError:
            pass
        QMessageBox.critical(None, paths.APP_NAME, f"Erro ao iniciar o {paths.APP_NAME}:\n{e}\n\nDetalhes salvos em: {paths.DATA_DIR / 'crash.log'}")
        sys.exit(1)
    if args.widget:
        QTimer.singleShot(1200, win.widget.open_popup)
    elif args.action:
        cmd, a = ACTIONS[args.action]
        QTimer.singleShot(2500, lambda: win.show_window() or win._exec_js(0, cmd, json.dumps(a)))
    sys.exit(app.exec())


if __name__ == "__main__":
    main()
