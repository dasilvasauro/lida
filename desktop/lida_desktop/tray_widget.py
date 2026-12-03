"""Widget rápido na bandeja do sistema (port do widget KDE `org.lida.foco` para Windows e Linux).

Abre ancorado perto da bandeja do sistema (ou pelo atalho global personalizável) com foco imediato
no campo de adição rápida em linguagem natural, além de:
- cartão "Em foco" / Pomodoro ao vivo (Concluir, Pomodoro, Reiniciar, Parar foco);
- abas Hoje · Atrasadas · Entrada com conclusão e foco em 1 clique;
- hábitos do dia (clique soma +1);
- registro rápido de água (Copo / Garrafa);
- botão para personalizar o atalho global ou abrir a janela principal.
"""

import threading
import time
from datetime import date

from PySide6.QtCore import QEvent, QPoint, QRectF, Qt, QTimer, Signal
from PySide6.QtGui import QColor, QCursor, QFont, QPainter, QPen
from PySide6.QtWidgets import (
    QApplication,
    QFrame,
    QHBoxLayout,
    QLabel,
    QLineEdit,
    QPushButton,
    QScrollArea,
    QSizePolicy,
    QVBoxLayout,
    QWidget,
)

from . import paths

WD = ["segunda", "terça", "quarta", "quinta", "sexta", "sábado", "domingo"]
MO = ["jan", "fev", "mar", "abr", "mai", "jun", "jul", "ago", "set", "out", "nov", "dez"]

DARK_PAL = {
    "bg": "#0f1217",
    "surface": "#151920",
    "surface2": "#1c212a",
    "surface3": "#242a35",
    "line": "#262c36",
    "text": "#e8ebf0",
    "muted": "#9aa2b0",
    "dim": "#6d7686",
    "accent": "#8b98ff",
    "onAccent": "#0f1217",
    "pos": "#5fe3b5",
    "neg": "#f2716b",
    "warn": "#f2c14e",
    "water": "#5aa9ff",
    "rec": "#e5484d",
    "p0": "#ff5c7a",
    "p1": "#ff9f43",
    "p2": "#5aa9ff",
    "p3": "#8b93a1",
    "p4": "#5d6573",
}

LIGHT_PAL = {
    "bg": "#f5f6f8",
    "surface": "#ffffff",
    "surface2": "#eef0f4",
    "surface3": "#e3e6ec",
    "line": "#dce0e8",
    "text": "#12151b",
    "muted": "#545c6a",
    "dim": "#8b93a1",
    "accent": "#4f5fe8",
    "onAccent": "#ffffff",
    "pos": "#0e8f6a",
    "neg": "#d64545",
    "warn": "#a87a06",
    "water": "#2f7fe0",
    "rec": "#e5484d",
    "p0": "#d92d4c",
    "p1": "#d4690f",
    "p2": "#2f7fe0",
    "p3": "#6b7382",
    "p4": "#a4abb7",
}

LIGHT_THEMES = {"claro", "manteiga", "aqua", "rosa", "tomate", "cinza", "laranja"}


def _fmt_sec(sec):
    sec = int(round(sec))
    sign = "-" if sec < 0 else ""
    sec = abs(sec)
    h, r = divmod(sec, 3600)
    m, s = divmod(r, 60)
    return f"{sign}{h}:{m:02d}:{s:02d}" if h else f"{sign}{m:02d}:{s:02d}"


def _fmt_ml(v):
    v = int(v or 0)
    if v >= 1000:
        return f"{v / 1000:.2f}".rstrip("0").rstrip(".").replace(".", ",") + " L"
    return f"{v} ml"


class ProgressRing(QWidget):
    """Pequeno anel de progresso de tarefas do dia."""

    def __init__(self, parent=None):
        super().__init__(parent)
        self.setFixedSize(36, 36)
        self.done = 0
        self.total = 0
        self.accent = QColor("#8b98ff")
        self.track = QColor("#262c36")
        self.text_col = QColor("#e8ebf0")

    def set_data(self, done, total, pal):
        self.done = int(done or 0)
        self.total = int(total or 0)
        self.accent = QColor(pal["pos"] if self.total > 0 and self.done >= self.total else pal["accent"])
        self.track = QColor(pal["surface3"])
        self.text_col = QColor(pal["text"])
        self.update()

    def paintEvent(self, _ev):
        p = QPainter(self)
        p.setRenderHint(QPainter.RenderHint.Antialiasing)
        rect = QRectF(3.5, 3.5, self.width() - 7, self.height() - 7)
        p.setPen(QPen(self.track, 3.2))
        p.drawEllipse(rect)
        frac = (self.done / self.total) if self.total > 0 else 0.0
        if frac > 0:
            pen = QPen(self.accent, 3.2)
            pen.setCapStyle(Qt.PenCapStyle.RoundCap)
            p.setPen(pen)
            p.drawArc(rect, 90 * 16, -int(min(1.0, frac) * 360 * 16))
        p.setPen(self.text_col)
        f = QFont(self.font())
        f.setPixelSize(10)
        f.setBold(True)
        p.setFont(f)
        p.drawText(self.rect(), Qt.AlignmentFlag.AlignCenter, f"{self.done}/{self.total}")


class TrayWidget(QWidget):
    """Popup na bandeja para criação rápida de tarefas, foco, Pomodoro, hábitos e água."""

    open_main = Signal(str)
    edit_shortcut = Signal()
    _cmd_done = Signal(str, object)

    def __init__(self, hub, tray_icon, get_shortcut, parent=None):
        super().__init__(parent)
        self.hub = hub
        self.tray = tray_icon
        self.get_shortcut = get_shortcut
        self.state = {}
        self.tab = 0
        self._last_hide = 0.0
        self._pal = DARK_PAL

        self.setWindowFlags(
            Qt.WindowType.Tool
            | Qt.WindowType.FramelessWindowHint
            | Qt.WindowType.WindowStaysOnTopHint
        )
        self.setAttribute(Qt.WidgetAttribute.WA_TranslucentBackground, True)
        self.setFixedWidth(380)
        self.setMaximumHeight(580)

        self._cmd_done.connect(self._on_cmd_done)
        self._build_ui()
        self._apply_theme(DARK_PAL)

        self._tick = QTimer(self)
        self._tick.timeout.connect(self._update_timers)
        self._tick.start(1000)

    # ------------------------------------------------------------------ UI
    def _build_ui(self):
        outer = QVBoxLayout(self)
        outer.setContentsMargins(6, 6, 6, 6)

        self.card = QFrame(self)
        self.card.setObjectName("card")
        outer.addWidget(self.card)

        root = QVBoxLayout(self.card)
        root.setContentsMargins(14, 14, 14, 12)
        root.setSpacing(10)

        # Cabeçalho
        head = QHBoxLayout()
        head.setSpacing(10)
        title_col = QVBoxLayout()
        title_col.setSpacing(1)
        title_row = QHBoxLayout()
        title_row.setSpacing(6)
        self.lbl_title = QLabel("Hoje")
        self.lbl_title.setObjectName("title")
        title_row.addWidget(self.lbl_title)
        if paths.IS_ESSENTIAL:
            self.lbl_badge = QLabel("ESSENTIAL")
            self.lbl_badge.setObjectName("badge")
            title_row.addWidget(self.lbl_badge)
        title_row.addStretch(1)
        self.lbl_sub = QLabel("")
        self.lbl_sub.setObjectName("muted")
        title_col.addLayout(title_row)
        title_col.addWidget(self.lbl_sub)
        head.addLayout(title_col, 1)

        self.ring = ProgressRing(self.card)
        head.addWidget(self.ring)

        self.btn_open = QPushButton("↗")
        self.btn_open.setObjectName("iconBtn")
        self.btn_open.setFixedSize(30, 30)
        self.btn_open.setToolTip(f"Abrir o {paths.APP_NAME}")
        self.btn_open.clicked.connect(lambda: (self.hide(), self.open_main.emit("")))
        head.addWidget(self.btn_open)
        root.addLayout(head)

        # Adição rápida em linguagem natural (foco imediato ao abrir)
        add_box = QFrame()
        add_box.setObjectName("addBox")
        add_row = QHBoxLayout(add_box)
        add_row.setContentsMargins(10, 4, 6, 4)
        add_row.setSpacing(6)
        plus = QLabel("+")
        plus.setObjectName("plusGlyph")
        add_row.addWidget(plus)
        self.quick_in = QLineEdit()
        self.quick_in.setObjectName("quickIn")
        self.quick_in.setPlaceholderText("Nova tarefa: pagar luz amanhã 10h p1 #casa")
        self.quick_in.returnPressed.connect(self._add_quick)
        add_row.addWidget(self.quick_in, 1)
        self.btn_add = QPushButton("↵")
        self.btn_add.setObjectName("addBtn")
        self.btn_add.setFixedSize(26, 26)
        self.btn_add.setToolTip("Adicionar tarefa (Enter)")
        self.btn_add.clicked.connect(self._add_quick)
        add_row.addWidget(self.btn_add)
        root.addWidget(add_box)

        self.lbl_status = QLabel("Datas, horário, p0–p4, #projeto e @etiqueta são entendidos.")
        self.lbl_status.setObjectName("hint")
        self.lbl_status.setWordWrap(True)
        root.addWidget(self.lbl_status)

        # Cartão Em foco / Pomodoro
        self.focus_box = QFrame()
        self.focus_box.setObjectName("focusBox")
        fl = QVBoxLayout(self.focus_box)
        fl.setContentsMargins(11, 9, 11, 9)
        fl.setSpacing(6)
        ftop = QHBoxLayout()
        self.lbl_fkind = QLabel("● EM FOCO")
        self.lbl_fkind.setObjectName("focusKind")
        self.lbl_ftimer = QLabel("")
        self.lbl_ftimer.setObjectName("focusTimer")
        ftop.addWidget(self.lbl_fkind, 1)
        ftop.addWidget(self.lbl_ftimer)
        fl.addLayout(ftop)
        self.lbl_ftitle = QLabel("")
        self.lbl_ftitle.setObjectName("focusTitle")
        self.lbl_ftitle.setWordWrap(True)
        fl.addWidget(self.lbl_ftitle)
        fbtns = QHBoxLayout()
        fbtns.setSpacing(6)
        self.btn_fdone = QPushButton("✓ Concluir")
        self.btn_fdone.setObjectName("primaryPill")
        self.btn_fdone.clicked.connect(lambda: self._run("focus", {"action": "done"}, "Concluindo…"))
        self.btn_fpomo = QPushButton("▶ Pomodoro")
        self.btn_fpomo.setObjectName("pill")
        self.btn_fpomo.clicked.connect(lambda: self._run("pomo", {"action": "toggle"}))
        self.btn_freset = QPushButton("↻")
        self.btn_freset.setObjectName("iconBtn")
        self.btn_freset.setFixedSize(26, 26)
        self.btn_freset.setToolTip("Reiniciar Pomodoro")
        self.btn_freset.clicked.connect(lambda: self._run("pomo", {"action": "reset"}))
        self.btn_fstop = QPushButton("✕")
        self.btn_fstop.setObjectName("iconBtn")
        self.btn_fstop.setFixedSize(26, 26)
        self.btn_fstop.setToolTip("Parar foco")
        self.btn_fstop.clicked.connect(lambda: self._run("focus", {"action": "stop"}))
        fbtns.addWidget(self.btn_fdone)
        fbtns.addWidget(self.btn_fpomo)
        fbtns.addWidget(self.btn_freset)
        fbtns.addStretch(1)
        fbtns.addWidget(self.btn_fstop)
        fl.addLayout(fbtns)
        root.addWidget(self.focus_box)

        # Barra compacta quando nada em foco
        self.nofocus_row = QWidget()
        nfl = QHBoxLayout(self.nofocus_row)
        nfl.setContentsMargins(2, 0, 2, 0)
        nfl.setSpacing(8)
        nf_lbl = QLabel("Nada em foco. Clique em ◎ numa tarefa para focar.")
        nf_lbl.setObjectName("muted")
        nf_lbl.setWordWrap(True)
        btn_start_pomo = QPushButton("▶ Pomodoro")
        btn_start_pomo.setObjectName("pill")
        btn_start_pomo.clicked.connect(lambda: self._run("pomo", {"action": "start"}))
        nfl.addWidget(nf_lbl, 1)
        nfl.addWidget(btn_start_pomo)
        root.addWidget(self.nofocus_row)

        # Abas: Hoje · Atrasadas · Entrada
        tabs_frame = QFrame()
        tabs_frame.setObjectName("tabsFrame")
        trow = QHBoxLayout(tabs_frame)
        trow.setContentsMargins(3, 3, 3, 3)
        trow.setSpacing(3)
        self.tab_btns = []
        for idx, label in enumerate(("Hoje", "Atrasadas", "Entrada")):
            b = QPushButton(label)
            b.setObjectName("tabBtn")
            b.setCheckable(True)
            b.clicked.connect(lambda _=False, i=idx: self._set_tab(i))
            trow.addWidget(b, 1)
            self.tab_btns.append(b)
        self.tab_btns[0].setChecked(True)
        root.addWidget(tabs_frame)

        # Lista rolável de tarefas
        self.scroll = QScrollArea()
        self.scroll.setObjectName("taskScroll")
        self.scroll.setWidgetResizable(True)
        self.scroll.setFrameShape(QFrame.Shape.NoFrame)
        self.scroll.setMinimumHeight(150)
        self.scroll.setMaximumHeight(220)
        self.list_host = QWidget()
        self.list_host.setObjectName("listHost")
        self.list_lay = QVBoxLayout(self.list_host)
        self.list_lay.setContentsMargins(0, 2, 0, 2)
        self.list_lay.setSpacing(3)
        self.scroll.setWidget(self.list_host)
        root.addWidget(self.scroll, 1)

        # Hábitos do dia
        self.habits_wrap = QWidget()
        self.habits_lay = QHBoxLayout(self.habits_wrap)
        self.habits_lay.setContentsMargins(0, 2, 0, 0)
        self.habits_lay.setSpacing(6)
        root.addWidget(self.habits_wrap)

        # Água + rodapé com atalho
        sep = QFrame()
        sep.setFrameShape(QFrame.Shape.HLine)
        sep.setObjectName("sep")
        root.addWidget(sep)

        water_row = QHBoxLayout()
        water_row.setSpacing(6)
        self.lbl_water = QLabel("💧 Água")
        self.lbl_water.setObjectName("waterLbl")
        self.btn_glass = QPushButton("Copo")
        self.btn_glass.setObjectName("pill")
        self.btn_glass.clicked.connect(lambda: self._run("water", {"ml": "copo"}))
        self.btn_bottle = QPushButton("Garrafa")
        self.btn_bottle.setObjectName("pill")
        self.btn_bottle.clicked.connect(lambda: self._run("water", {"ml": "garrafa"}))
        water_row.addWidget(self.lbl_water, 1)
        water_row.addWidget(self.btn_glass)
        water_row.addWidget(self.btn_bottle)
        root.addLayout(water_row)

        foot = QHBoxLayout()
        foot.setSpacing(6)
        self.btn_shortcut = QPushButton("")
        self.btn_shortcut.setObjectName("shortcutBtn")
        self.btn_shortcut.setToolTip("Personalizar o atalho de teclado global")
        self.btn_shortcut.clicked.connect(lambda: (self.hide(), self.edit_shortcut.emit()))
        foot.addWidget(self.btn_shortcut)
        foot.addStretch(1)
        esc_lbl = QLabel("Esc fecha")
        esc_lbl.setObjectName("hint")
        foot.addWidget(esc_lbl)
        root.addLayout(foot)

    def _apply_theme(self, pal):
        self._pal = pal
        self.setStyleSheet(
            f"""
            QFrame#card {{
                background: {pal['bg']};
                border: 1px solid {pal['line']};
                border-radius: 14px;
            }}
            QLabel {{ color: {pal['text']}; background: transparent; }}
            QLabel#title {{ font-size: 16px; font-weight: 800; }}
            QLabel#badge {{
                background: {pal['surface2']};
                color: {pal['accent']};
                border: 1px solid {pal['accent']};
                border-radius: 8px;
                padding: 1px 6px;
                font-size: 9px;
                font-weight: 800;
            }}
            QLabel#muted {{ color: {pal['muted']}; font-size: 12px; }}
            QLabel#hint {{ color: {pal['dim']}; font-size: 11px; }}
            QLabel#plusGlyph {{ color: {pal['accent']}; font-size: 18px; font-weight: 800; }}
            QLabel#waterLbl {{ color: {pal['water']}; font-size: 12px; font-weight: 700; }}
            QFrame#addBox {{
                background: {pal['surface']};
                border: 1.5px solid {pal['line']};
                border-radius: 10px;
            }}
            QLineEdit#quickIn {{
                background: transparent;
                border: none;
                color: {pal['text']};
                font-size: 13px;
                padding: 5px 0;
            }}
            QPushButton#addBtn {{
                background: {pal['accent']};
                color: {pal['onAccent']};
                border: none;
                border-radius: 7px;
                font-weight: 800;
            }}
            QFrame#focusBox {{
                background: {pal['surface']};
                border: 1px solid {pal['rec']};
                border-radius: 12px;
            }}
            QLabel#focusKind {{ color: {pal['rec']}; font-size: 10px; font-weight: 800; letter-spacing: 0.6px; }}
            QLabel#focusTimer {{ color: {pal['text']}; font-size: 13px; font-weight: 800; }}
            QLabel#focusTitle {{ color: {pal['text']}; font-size: 14px; font-weight: 700; }}
            QFrame#tabsFrame {{
                background: {pal['surface2']};
                border-radius: 9px;
            }}
            QPushButton#tabBtn {{
                background: transparent;
                color: {pal['muted']};
                border: none;
                border-radius: 7px;
                padding: 5px 6px;
                font-size: 12px;
                font-weight: 700;
            }}
            QPushButton#tabBtn:checked {{
                background: {pal['surface']};
                color: {pal['text']};
                border: 1px solid {pal['line']};
            }}
            QScrollArea#taskScroll, QWidget#listHost {{
                background: transparent;
                border: none;
            }}
            QPushButton#primaryPill {{
                background: {pal['accent']};
                color: {pal['onAccent']};
                border: none;
                border-radius: 12px;
                padding: 5px 12px;
                font-size: 12px;
                font-weight: 700;
            }}
            QPushButton#pill {{
                background: {pal['surface2']};
                color: {pal['text']};
                border: 1px solid {pal['line']};
                border-radius: 12px;
                padding: 4px 10px;
                font-size: 12px;
                font-weight: 600;
            }}
            QPushButton#pill:hover {{ background: {pal['surface3']}; }}
            QPushButton#habitChip {{
                background: {pal['surface2']};
                color: {pal['text']};
                border: 1px solid {pal['line']};
                border-radius: 13px;
                padding: 4px 9px;
                font-size: 11px;
                font-weight: 600;
            }}
            QPushButton#habitChip[done="true"] {{
                border-color: {pal['pos']};
                color: {pal['muted']};
            }}
            QPushButton#habitChip:hover {{ background: {pal['surface3']}; }}
            QPushButton#iconBtn {{
                background: transparent;
                color: {pal['muted']};
                border: none;
                border-radius: 14px;
                font-size: 13px;
                font-weight: 700;
            }}
            QPushButton#iconBtn:hover {{ background: {pal['surface3']}; color: {pal['text']}; }}
            QPushButton#shortcutBtn {{
                background: {pal['surface2']};
                color: {pal['muted']};
                border: 1px solid {pal['line']};
                border-radius: 7px;
                padding: 2px 8px;
                font-size: 11px;
                font-weight: 600;
            }}
            QPushButton#shortcutBtn:hover {{ color: {pal['text']}; border-color: {pal['accent']}; }}
            QFrame#sep {{ background: {pal['line']}; max-height: 1px; border: none; }}
            """
        )

    # ------------------------------------------------------------------ Comandos (assíncronos via Hub)
    def _run(self, cmd, args=None, busy_msg=""):
        if busy_msg:
            self._set_status(busy_msg)

        def worker():
            res = self.hub.request(cmd, args or {}, timeout=15.0)
            self._cmd_done.emit(cmd, res)

        threading.Thread(target=worker, daemon=True).start()

    def _on_cmd_done(self, cmd, res):
        if not isinstance(res, dict) or not res.get("ok"):
            err = (res or {}).get("error") or f"Não foi possível falar com o {paths.APP_NAME}."
            self._set_status(err, error=True)
            return
        if cmd == "add":
            title = (res.get("data") or {}).get("title") or "Tarefa"
            self._set_status(f"✓ Adicionada: {title}", ok=True)
        else:
            self._set_status("Datas, horário, p0–p4, #projeto e @etiqueta são entendidos.")

    def _set_status(self, text, error=False, ok=False):
        self.lbl_status.setText(text)
        col = self._pal["neg"] if error else (self._pal["pos"] if ok else self._pal["dim"])
        self.lbl_status.setStyleSheet(f"color: {col}; font-size: 11px;")

    def _add_quick(self):
        text = self.quick_in.text().strip()
        if not text:
            return
        self.quick_in.clear()
        self._run("add", {"text": text}, "Adicionando…")

    def _set_tab(self, idx):
        self.tab = idx
        for i, b in enumerate(self.tab_btns):
            b.setChecked(i == idx)
        self._rebuild_tasks()

    # ------------------------------------------------------------------ Estado
    def update_state(self, st):
        self.state = st or {}
        theme = ((self.state.get("ui") or {}).get("theme") or "grafite").lower()
        want_pal = LIGHT_PAL if theme in LIGHT_THEMES else DARK_PAL
        if want_pal is not self._pal:
            self._apply_theme(want_pal)

        d = date.today()
        ipl = self.state.get("ipl")
        sub = f"{WD[d.weekday()]}, {d.day} {MO[d.month - 1]}"
        if ipl is not None:
            sub += f"  ·  IPL {ipl}"
        self.lbl_sub.setText(sub)

        gl = self.state.get("glance") or {}
        t = gl.get("tasks") or {}
        self.ring.set_data(t.get("done", 0), t.get("total", 0), self._pal)

        today_list = self.state.get("today") or []
        d_iso = d.isoformat()
        overdue = [x for x in today_list if x.get("due") and x["due"] < d_iso]
        inbox_n = self.state.get("inbox") or 0
        self.tab_btns[0].setText(f"Hoje ({len(today_list)})" if today_list else "Hoje")
        self.tab_btns[1].setText(f"Atrasadas ({len(overdue)})" if overdue else "Atrasadas")
        self.tab_btns[2].setText(f"Entrada ({inbox_n})" if inbox_n else "Entrada")

        self._update_timers()
        self._rebuild_tasks()
        self._rebuild_habits()
        self._update_water()
        self._update_shortcut_label()

    def _update_shortcut_label(self):
        sc = self.get_shortcut() or ""
        self.btn_shortcut.setText(f"⌨ {sc}" if sc else "⌨ Definir atalho")

    def _update_timers(self):
        fz = self.state.get("focus") or {}
        ftask = fz.get("task")
        pomo = fz.get("pomo") or {}
        tmr = fz.get("timer")
        pomo_on = bool(pomo.get("running") or pomo.get("active"))
        show_focus = bool(ftask or pomo_on or tmr)
        self.focus_box.setVisible(show_focus)
        self.nofocus_row.setVisible(not show_focus)
        if not show_focus:
            return
        now_ms = time.time() * 1000
        self.lbl_fkind.setText("● EM FOCO" if ftask else "⏱ POMODORO")
        self.lbl_ftitle.setVisible(bool(ftask))
        if ftask:
            self.lbl_ftitle.setText(ftask.get("title") or "")
        if tmr:
            sec = (tmr["endsAt"] - now_ms) / 1000 if tmr.get("running") and tmr.get("endsAt") else tmr.get("leftSec", 0)
            self.lbl_ftimer.setText(_fmt_sec(sec))
        elif pomo_on:
            sec = (pomo["endsAt"] - now_ms) / 1000 if pomo.get("running") and pomo.get("endsAt") else pomo.get("leftSec", 0)
            mode = "Foco" if pomo.get("mode") == "focus" else "Pausa"
            self.lbl_ftimer.setText(f"{mode} · {_fmt_sec(sec)}")
        elif ftask and fz.get("since"):
            self.lbl_ftimer.setText(_fmt_sec((now_ms - fz["since"]) / 1000))
        else:
            self.lbl_ftimer.setText("")
        self.btn_fdone.setVisible(bool(ftask))
        self.btn_fstop.setVisible(bool(ftask))
        self.btn_fpomo.setVisible(not bool(tmr))
        self.btn_fpomo.setText("⏸ Pausar" if pomo.get("running") else ("▶ Continuar" if pomo.get("active") else "▶ Pomodoro"))
        self.btn_freset.setVisible(bool(pomo.get("active")) and not bool(tmr))

    def _clear_layout(self, lay):
        while lay.count():
            item = lay.takeAt(0)
            w = item.widget()
            if w is not None:
                w.deleteLater()

    def _rebuild_tasks(self):
        self._clear_layout(self.list_lay)
        today_list = self.state.get("today") or []
        d_iso = date.today().isoformat()
        if self.tab == 1:
            items = [x for x in today_list if x.get("due") and x["due"] < d_iso]
        elif self.tab == 2:
            items = self.state.get("inboxList") or []
        else:
            items = today_list

        ftask = (self.state.get("focus") or {}).get("task") or {}
        focus_id = ftask.get("id")

        if not items:
            empty_txt = "Nada atrasado." if self.tab == 1 else ("Entrada vazia." if self.tab == 2 else "Nada pendente para hoje.")
            lbl = QLabel(empty_txt)
            lbl.setObjectName("muted")
            lbl.setAlignment(Qt.AlignmentFlag.AlignCenter)
            lbl.setContentsMargins(0, 28, 0, 28)
            self.list_lay.addWidget(lbl)
            self.list_lay.addStretch(1)
            return

        for t in items[:15]:
            row_frame = QFrame()
            in_focus = bool(focus_id and t.get("id") == focus_id)
            bg = self._pal["surface2"] if in_focus else "transparent"
            border = f"1px solid {self._pal['rec']}" if in_focus else "none"
            row_frame.setStyleSheet(f"QFrame {{ background: {bg}; border: {border}; border-radius: 9px; }}")
            rl = QHBoxLayout(row_frame)
            rl.setContentsMargins(6, 5, 4, 5)
            rl.setSpacing(8)

            prio = (t.get("priority") or "P4").lower()
            pcol = self._pal.get(prio, self._pal["p4"])
            chk = QPushButton("")
            chk.setFixedSize(18, 18)
            chk.setToolTip("Concluir tarefa")
            chk.setCursor(Qt.CursorShape.PointingHandCursor)
            chk.setStyleSheet(
                f"QPushButton {{ background: transparent; border: 2px solid {pcol}; border-radius: 9px; }}"
                f"QPushButton:hover {{ background: {pcol}; }}"
            )
            tid = t["id"]
            chk.clicked.connect(lambda _=False, i=tid: self._run("done", {"ref": i}, "Concluindo…"))
            rl.addWidget(chk)

            col = QVBoxLayout()
            col.setSpacing(1)
            title = QLabel(t.get("title") or "")
            title.setSizePolicy(QSizePolicy.Policy.Expanding, QSizePolicy.Policy.Preferred)
            title.setStyleSheet(f"color: {self._pal['text']}; font-size: 13px; font-weight: {'700' if prio in ('p0', 'p1') else '600'};")
            col.addWidget(title)

            late = bool(t.get("due") and t["due"] < d_iso)
            subs = t.get("subtasks") or []
            meta_parts = []
            if late:
                meta_parts.append("atrasada")
            if t.get("time"):
                meta_parts.append(t["time"])
            if subs:
                meta_parts.append(f"{sum(1 for s in subs if s.get('done'))}/{len(subs)} subtarefas")
            if t.get("project"):
                meta_parts.append(t["project"])
            if meta_parts:
                ml = QLabel(" · ".join(meta_parts))
                ml.setStyleSheet(f"color: {self._pal['neg'] if late else self._pal['muted']}; font-size: 11px;")
                col.addWidget(ml)
            rl.addLayout(col, 1)

            fbtn = QPushButton("◎")
            fbtn.setObjectName("iconBtn")
            fbtn.setFixedSize(26, 26)
            fbtn.setToolTip("Parar foco" if in_focus else "Focar nesta tarefa")
            if in_focus:
                fbtn.setStyleSheet(f"color: {self._pal['rec']}; font-weight: 800; border: none; background: transparent;")
            fbtn.clicked.connect(
                lambda _=False, i=tid, cur=in_focus: self._run("focus", {"action": "stop"} if cur else {"ref": i})
            )
            rl.addWidget(fbtn)
            self.list_lay.addWidget(row_frame)

        self.list_lay.addStretch(1)

    def _rebuild_habits(self):
        self._clear_layout(self.habits_lay)
        hs = (self.state.get("habits") or [])[:4]
        self.habits_wrap.setVisible(bool(hs))
        if not hs:
            return
        for h in hs:
            mark = "✓ " if h.get("done") else ((h.get("icon") + " ") if h.get("icon") else "")
            prog = f" {h.get('count', 0)}/{h.get('goal', 1)}" if (h.get("goal") or 1) > 1 else ""
            b = QPushButton(f"{mark}{h.get('title', '')}{prog}")
            b.setObjectName("habitChip")
            b.setProperty("done", "true" if h.get("done") else "false")
            b.setCursor(Qt.CursorShape.PointingHandCursor)
            hid = h["id"]
            b.clicked.connect(lambda _=False, i=hid: self._run("habit", {"ref": i}))
            self.habits_lay.addWidget(b)
        self.habits_lay.addStretch(1)

    def _update_water(self):
        w = self.state.get("water") or {}
        ml = int(w.get("ml") or 0)
        goal = int(w.get("goal") or 2000)
        left = max(0, goal - ml)
        self.lbl_water.setText(f"💧 {_fmt_ml(ml)} / {_fmt_ml(goal)}" if left > 0 else f"💧 Meta batida ({_fmt_ml(ml)})")
        self.btn_glass.setText(f"Copo ({_fmt_ml(w.get('glass') or 250)})")
        self.btn_bottle.setText(f"Garrafa ({_fmt_ml(w.get('bottle') or 500)})")

    # ------------------------------------------------------------------ Posicionamento e foco
    def _position_near_tray(self):
        self.adjustSize()
        w, h = self.width(), self.height()
        tray_geo = self.tray.geometry() if self.tray else None
        if tray_geo and tray_geo.isValid() and tray_geo.width() > 0:
            anchor = tray_geo.center()
            screen = QApplication.screenAt(anchor) or QApplication.primaryScreen()
        else:
            screen = QApplication.screenAt(QCursor.pos()) or QApplication.primaryScreen()
            anchor = None
        avail = screen.availableGeometry()
        if anchor and tray_geo and tray_geo.isValid():
            x = min(max(avail.left() + 8, anchor.x() - w // 2), avail.right() - w - 8)
            if anchor.y() > avail.center().y():
                y = avail.bottom() - h - 8
            else:
                y = avail.top() + 8
        else:
            # Canto inferior direito acima da barra de tarefas (padrão do Windows).
            x = avail.right() - w - 12
            y = avail.bottom() - h - 12
        self.move(QPoint(int(x), int(y)))

    def open_popup(self):
        self._update_shortcut_label()
        self._position_near_tray()
        self.show()
        self.raise_()
        self.activateWindow()
        self.quick_in.setFocus()
        self.quick_in.selectAll()

    def toggle_popup(self):
        if self.isVisible():
            self.hide()
            return
        # Evita reabrir imediatamente se o usuário clicou na bandeja logo após o blur.
        if time.monotonic() - self._last_hide < 0.22:
            return
        self.open_popup()

    def keyPressEvent(self, event):
        if event.key() == Qt.Key.Key_Escape:
            self.hide()
            return
        super().keyPressEvent(event)

    def changeEvent(self, event):
        if event.type() == QEvent.Type.ActivationChange and not self.isActiveWindow() and self.isVisible():
            self._last_hide = time.monotonic()
            self.hide()
        super().changeEvent(event)
