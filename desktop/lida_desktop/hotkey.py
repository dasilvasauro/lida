"""Atalho de teclado global personalizável para ativar o widget rápido na bandeja.

- Windows: registra o atalho global nativamente via Win32 RegisterHotKey / WM_HOTKEY (ctypes),
  funcionando de qualquer programa mesmo com o Lida minimizado na bandeja.
- Linux: guarda a preferência e orienta o comando `lida widget` (ou `lida-desktop --widget`)
  para vincular nas configurações de atalhos do KDE/GNOME.
"""

import ctypes
import sys

from PySide6.QtCore import QAbstractNativeEventFilter, QObject, Qt, Signal
from PySide6.QtWidgets import QDialog, QHBoxLayout, QLabel, QPushButton, QVBoxLayout

from . import paths

IS_WINDOWS = sys.platform == "win32"

WM_HOTKEY = 0x0312
MOD_ALT = 0x0001
MOD_CONTROL = 0x0002
MOD_SHIFT = 0x0004
MOD_WIN = 0x0008
MOD_NOREPEAT = 0x4000

_MOD_MAP = {
    "ctrl": MOD_CONTROL,
    "control": MOD_CONTROL,
    "alt": MOD_ALT,
    "shift": MOD_SHIFT,
    "win": MOD_WIN,
    "meta": MOD_WIN,
    "super": MOD_WIN,
}

_SPECIAL_VK = {
    "space": 0x20,
    "espaço": 0x20,
    "tab": 0x09,
    "enter": 0x0D,
    "return": 0x0D,
    "esc": 0x1B,
    "escape": 0x1B,
    "backspace": 0x08,
    "delete": 0x2E,
    "del": 0x2E,
    "insert": 0x2D,
    "home": 0x24,
    "end": 0x23,
    "pageup": 0x21,
    "pagedown": 0x22,
    "up": 0x26,
    "down": 0x28,
    "left": 0x25,
    "right": 0x27,
    "plus": 0xBB,
    "minus": 0xBD,
}
for _i in range(1, 13):
    _SPECIAL_VK[f"f{_i}"] = 0x70 + (_i - 1)


def parse_shortcut(text):
    """Converte 'Ctrl+Alt+L' em (mods_mask, vk_code, canonical_str). Levanta ValueError se inválido."""
    raw = str(text or "").strip()
    if not raw:
        return 0, 0, ""
    parts = [p.strip() for p in raw.split("+") if p.strip()]
    mods = 0
    mod_labels = []
    key_part = ""
    for p in parts:
        low = p.lower()
        if low in _MOD_MAP:
            bit = _MOD_MAP[low]
            if not (mods & bit):
                mods |= bit
                mod_labels.append({MOD_CONTROL: "Ctrl", MOD_ALT: "Alt", MOD_SHIFT: "Shift", MOD_WIN: "Win"}[bit])
        else:
            key_part = p
    if not key_part:
        raise ValueError("Inclua uma tecla além dos modificadores (ex.: Ctrl+Alt+L).")
    if not mods:
        raise ValueError("Use pelo menos um modificador (Ctrl, Alt, Shift ou Win) no atalho global.")
    low_k = key_part.lower()
    if low_k in _SPECIAL_VK:
        vk = _SPECIAL_VK[low_k]
        key_label = "Space" if low_k in ("space", "espaço") else key_part.upper() if low_k.startswith("f") else key_part.capitalize()
    elif len(key_part) == 1 and key_part.isalnum():
        vk = ord(key_part.upper())
        key_label = key_part.upper()
    else:
        raise ValueError(f"Tecla não suportada para atalho global: {key_part}")
    order = {"Ctrl": 0, "Alt": 1, "Shift": 2, "Win": 3}
    mod_labels.sort(key=lambda m: order.get(m, 9))
    canonical = "+".join(mod_labels + [key_label])
    return mods, vk, canonical


def _qt_key_to_name(key):
    if Qt.Key.Key_A <= key <= Qt.Key.Key_Z:
        return chr(ord("A") + (key - Qt.Key.Key_A))
    if Qt.Key.Key_0 <= key <= Qt.Key.Key_9:
        return chr(ord("0") + (key - Qt.Key.Key_0))
    if Qt.Key.Key_F1 <= key <= Qt.Key.Key_F12:
        return f"F{1 + (key - Qt.Key.Key_F1)}"
    specials = {
        Qt.Key.Key_Space: "Space",
        Qt.Key.Key_Tab: "Tab",
        Qt.Key.Key_Return: "Enter",
        Qt.Key.Key_Enter: "Enter",
        Qt.Key.Key_Insert: "Insert",
        Qt.Key.Key_Delete: "Delete",
        Qt.Key.Key_Home: "Home",
        Qt.Key.Key_End: "End",
        Qt.Key.Key_PageUp: "PageUp",
        Qt.Key.Key_PageDown: "PageDown",
        Qt.Key.Key_Up: "Up",
        Qt.Key.Key_Down: "Down",
        Qt.Key.Key_Left: "Left",
        Qt.Key.Key_Right: "Right",
    }
    return specials.get(key, "")


class _WinEventFilter(QAbstractNativeEventFilter):
    """Captura WM_HOTKEY na fila nativa de eventos do Windows."""

    def __init__(self, hotkey_id, callback):
        super().__init__()
        self.hotkey_id = hotkey_id
        self.callback = callback

    def nativeEventFilter(self, event_type, message):
        if event_type in (b"windows_generic_MSG", b"windows_dispatcher_MSG"):
            try:
                from ctypes import wintypes

                msg = ctypes.cast(int(message), ctypes.POINTER(wintypes.MSG)).contents
                if msg.message == WM_HOTKEY and msg.wParam == self.hotkey_id:
                    self.callback()
                    return True, 0
            except Exception:  # noqa: BLE001
                pass
        return False, 0


class GlobalHotkey(QObject):
    """Gerencia o registro e o disparo do atalho global do widget rápido."""

    triggered = Signal()

    def __init__(self, app, hotkey_id=0x4C44, parent=None):
        super().__init__(parent)
        self._app = app
        self._id = hotkey_id
        self._registered = False
        self._shortcut = ""
        self._filter = None
        if IS_WINDOWS:
            self._filter = _WinEventFilter(self._id, self.triggered.emit)
            self._app.installNativeEventFilter(self._filter)

    @property
    def shortcut(self):
        return self._shortcut

    @property
    def is_active(self):
        return self._registered

    def unregister(self):
        if IS_WINDOWS and self._registered:
            try:
                ctypes.windll.user32.UnregisterHotKey(None, self._id)
            except Exception:  # noqa: BLE001
                pass
        self._registered = False

    def register(self, shortcut_str):
        """Registra um novo atalho global. Devolve (ok, canonical_str, mensagem_erro)."""
        self.unregister()
        if not str(shortcut_str or "").strip():
            self._shortcut = ""
            return True, "", ""
        try:
            mods, vk, canonical = parse_shortcut(shortcut_str)
        except ValueError as e:
            return False, self._shortcut, str(e)
        self._shortcut = canonical
        if not IS_WINDOWS:
            return True, canonical, ""
        ok = bool(ctypes.windll.user32.RegisterHotKey(None, self._id, mods | MOD_NOREPEAT, vk))
        if not ok:
            return False, canonical, f"O atalho {canonical} já está em uso por outro programa no Windows."
        self._registered = True
        return True, canonical, ""

    def dispose(self):
        self.unregister()
        if self._filter is not None:
            self._app.removeNativeEventFilter(self._filter)
            self._filter = None


class _KeyCaptureLabel(QLabel):
    captured = Signal(str)

    def __init__(self, current="", parent=None):
        super().__init__(parent)
        self.setFocusPolicy(Qt.FocusPolicy.StrongFocus)
        self.setAlignment(Qt.AlignmentFlag.AlignCenter)
        self.setMinimumHeight(46)
        self._value = current
        self._update_text()

    def set_value(self, val):
        self._value = val
        self._update_text()

    def value(self):
        return self._value

    def _update_text(self):
        self.setText(self._value or "Pressione a combinação desejada…")

    def keyPressEvent(self, event):
        key = event.key()
        if key in (Qt.Key.Key_Control, Qt.Key.Key_Shift, Qt.Key.Key_Alt, Qt.Key.Key_Meta, Qt.Key.Key_Super_L, Qt.Key.Key_Super_R):
            return
        if key == Qt.Key.Key_Escape:
            event.ignore()
            return
        name = _qt_key_to_name(key)
        if not name:
            return
        mods = event.modifiers()
        parts = []
        if mods & Qt.KeyboardModifier.ControlModifier:
            parts.append("Ctrl")
        if mods & Qt.KeyboardModifier.AltModifier:
            parts.append("Alt")
        if mods & Qt.KeyboardModifier.ShiftModifier:
            parts.append("Shift")
        if mods & Qt.KeyboardModifier.MetaModifier:
            parts.append("Win")
        if not parts:
            return
        combo = "+".join(parts + [name])
        try:
            _, _, canonical = parse_shortcut(combo)
        except ValueError:
            return
        self.set_value(canonical)
        self.captured.emit(canonical)


class ShortcutDialog(QDialog):
    """Janela para personalizar o atalho global do widget rápido."""

    def __init__(self, current="", parent=None):
        super().__init__(parent)
        self.setWindowTitle(f"Atalho do widget rápido · {paths.APP_NAME}")
        self.setModal(True)
        self.setFixedWidth(400)
        self.selected = current

        lay = QVBoxLayout(self)
        lay.setContentsMargins(20, 18, 20, 18)
        lay.setSpacing(12)

        intro = QLabel(
            "Clique na caixa abaixo e pressione o atalho desejado (com Ctrl, Alt, Shift ou Win).\n"
            "Ele abre o widget rápido da bandeja de qualquer tela para criar tarefas instantaneamente."
        )
        intro.setWordWrap(True)
        lay.addWidget(intro)

        self.box = _KeyCaptureLabel(current, self)
        self.box.setStyleSheet(
            "QLabel { background: #1c212a; color: #e8ebf0; border: 2px solid #8b98ff; "
            "border-radius: 10px; font-size: 16px; font-weight: 700; padding: 8px; }"
        )
        lay.addWidget(self.box)

        if not IS_WINDOWS:
            note = QLabel(
                "No Linux (Wayland/X11), vincule este atalho nas Configurações do Sistema ao comando:\n"
                f"{'lida-essential' if paths.IS_ESSENTIAL else 'lida'} widget"
            )
            note.setWordWrap(True)
            note.setStyleSheet("color: #9aa2b0; font-size: 11px;")
            lay.addWidget(note)

        self.err_lbl = QLabel("")
        self.err_lbl.setWordWrap(True)
        self.err_lbl.setStyleSheet("color: #f2716b; font-size: 12px;")
        self.err_lbl.setVisible(False)
        lay.addWidget(self.err_lbl)

        row = QHBoxLayout()
        btn_def = QPushButton(f"Padrão ({paths.DEFAULT_SHORTCUT})")
        btn_def.clicked.connect(lambda: self.box.set_value(paths.DEFAULT_SHORTCUT))
        btn_clear = QPushButton("Desativar")
        btn_clear.clicked.connect(lambda: self.box.set_value(""))
        row.addWidget(btn_def)
        row.addWidget(btn_clear)
        row.addStretch(1)
        lay.addLayout(row)

        btns = QHBoxLayout()
        btns.addStretch(1)
        btn_cancel = QPushButton("Cancelar")
        btn_cancel.clicked.connect(self.reject)
        btn_ok = QPushButton("Salvar")
        btn_ok.setDefault(True)
        btn_ok.clicked.connect(self._on_save)
        btns.addWidget(btn_cancel)
        btns.addWidget(btn_ok)
        lay.addLayout(btns)

        self.box.setFocus()

    def _on_save(self):
        val = self.box.value().strip()
        if val:
            try:
                _, _, val = parse_shortcut(val)
            except ValueError as e:
                self.err_lbl.setText(str(e))
                self.err_lbl.setVisible(True)
                return
        self.selected = val
        self.accept()
