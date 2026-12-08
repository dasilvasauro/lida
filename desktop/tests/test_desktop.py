"""Testes automatizados do app desktop (Windows e Linux): paths, IPC, hotkey e TrayWidget."""

import os
import sys
import tempfile
import threading
import unittest
from pathlib import Path

sys.path.insert(0, str(Path(__file__).resolve().parents[1]))

from lida_desktop import ipc, paths  # noqa: E402


class TestPathsAndEditions(unittest.TestCase):
    def test_edition_isolation(self):
        paths.configure_edition("standard")
        std_port = paths.PORT
        std_data = paths.DATA_DIR
        std_conf = paths.CONFIG_DIR
        self.assertFalse(paths.IS_ESSENTIAL)
        self.assertEqual(paths.APP_NAME, "Lida")

        paths.configure_edition("essential")
        ess_port = paths.PORT
        ess_data = paths.DATA_DIR
        ess_conf = paths.CONFIG_DIR
        self.assertTrue(paths.IS_ESSENTIAL)
        self.assertEqual(paths.APP_NAME, "Lida Essential")

        self.assertNotEqual(std_port, ess_port)
        self.assertNotEqual(std_data, ess_data)
        self.assertNotEqual(std_conf, ess_conf)
        paths.configure_edition("standard")


class TestIPC(unittest.TestCase):
    def test_ipc_roundtrip(self):
        with tempfile.TemporaryDirectory() as tmp:
            old_sock, old_ipc, old_cache = paths.SOCKET, paths.IPC_FILE, paths.CACHE_DIR
            paths.CACHE_DIR = Path(tmp)
            paths.SOCKET = Path(tmp) / "test.sock"
            paths.IPC_FILE = Path(tmp) / "test-ipc.json"

            class DummyHub:
                def request(self, cmd, args, timeout=20.0):
                    return {"ok": True, "data": {"echo": cmd, "args": args}}

            srv = ipc.make_ipc_server(DummyHub())
            t = threading.Thread(target=srv.serve_forever, daemon=True)
            t.start()
            try:
                out = ipc.send_ipc({"cmd": "ping", "args": {"n": 42}}, timeout=5)
                self.assertTrue(out["ok"])
                self.assertEqual(out["data"]["echo"], "ping")
                self.assertEqual(out["data"]["args"]["n"], 42)
            finally:
                srv.shutdown()
                srv.server_close()
                ipc.cleanup_ipc()
                paths.SOCKET, paths.IPC_FILE, paths.CACHE_DIR = old_sock, old_ipc, old_cache


class TestHotkeyParser(unittest.TestCase):
    def test_parse_shortcuts(self):
        try:
            from lida_desktop.hotkey import parse_shortcut
        except ImportError:
            self.skipTest("PySide6 não instalado neste ambiente")

        mods, vk, canon = parse_shortcut("alt + ctrl + l")
        self.assertEqual(canon, "Ctrl+Alt+L")
        self.assertEqual(vk, ord("L"))
        self.assertGreater(mods, 0)

        _, vk_sp, canon_sp = parse_shortcut("Ctrl+Shift+Space")
        self.assertEqual(canon_sp, "Ctrl+Shift+Space")
        self.assertEqual(vk_sp, 0x20)

        with self.assertRaises(ValueError):
            parse_shortcut("L")  # sem modificador


class TestTrayWidgetSmoke(unittest.TestCase):
    def test_tray_widget_renders_state(self):
        try:
            os.environ.setdefault("QT_QPA_PLATFORM", "offscreen")
            from PySide6.QtWidgets import QApplication
            from lida_desktop.tray_widget import TrayWidget
        except ImportError:
            self.skipTest("PySide6 não instalado neste ambiente")

        app = QApplication.instance() or QApplication([])

        class DummyHub:
            def request(self, cmd, args, timeout=15.0):
                return {"ok": True, "data": {}}

        w = TrayWidget(DummyHub(), None, lambda: "Ctrl+Alt+L")
        w.update_state(
            {
                "edition": "essential",
                "ipl": 85,
                "glance": {"tasks": {"done": 2, "total": 4, "overdue": 1}},
                "today": [{"id": "t1", "title": "Revisar proposta", "priority": "P1", "due": "2026-12-03", "time": "10:00"}],
                "inbox": 1,
                "inboxList": [{"id": "t2", "title": "Ideia rápida", "priority": "P4"}],
                "habits": [{"id": "h1", "title": "Ler", "icon": "📚", "count": 1, "goal": 1, "done": True}],
                "water": {"ml": 750, "goal": 2000, "glass": 250, "bottle": 500},
                "ui": {"theme": "grafite"},
            }
        )
        self.assertIn("1", w.tab_btns[0].text())
        self.assertIn("Ctrl+Alt+L", w.btn_shortcut.text())
        w.close()
        app.processEvents()


class TestP2PManager(unittest.TestCase):
    def test_ping_sync_and_rotate(self):
        import tempfile
        from pathlib import Path
        import lida_desktop.p2p as p2p_mod

        class DummyHub:
            def __init__(self):
                self.last = None

            def request(self, cmd, args, timeout=15.0):
                self.last = (cmd, args)
                return {"ok": True, "data": {"records": [{"id": "t1", "del": False}], "maxU": "100", "merged": len(args.get("records", []))}}

        with tempfile.TemporaryDirectory() as td:
            old_file = p2p_mod.paths.P2P_FILE
            try:
                p2p_mod.paths.P2P_FILE = Path(td) / "p2p-sync.json"
                hub = DummyHub()
                mgr = p2p_mod.P2PManager(hub)
                st = mgr.status()
                self.assertTrue(st["pairCode"].startswith("LIDA-P2P:"))

                body = mgr.handle_message({"op": "ping", "token": "wrong"}, "usb")
                self.assertFalse(body["ok"])
                self.assertEqual(body.get("code"), "bad-token")

                body = mgr.handle_message({"op": "ping", "token": mgr.token, "device": "cel-1", "name": "Celular Trabalho"}, "usb")
                self.assertTrue(body["ok"])
                self.assertEqual(len(mgr.active_peers()), 1)
                self.assertEqual(mgr.active_peers()[0]["transport"], "usb")

                body = mgr.handle_message(
                    {"op": "sync", "token": mgr.token, "device": "cel-1", "name": "Celular Trabalho", "since": "", "records": [{"id": "t2", "del": True}]},
                    "bluetooth",
                )
                self.assertTrue(body["ok"])
                self.assertEqual(body["merged"], 1)
                self.assertEqual(hub.last[0], "p2p-sync")

                old_tok = mgr.token
                new_st = mgr.rotate_token()
                self.assertNotEqual(mgr.token, old_tok)
                self.assertTrue(new_st["pairCode"].startswith("LIDA-P2P:"))
                body = mgr.handle_message({"op": "ping", "token": old_tok}, "lan")
                self.assertFalse(body["ok"])

                # Garante que start()/stop() (HTTP + Bluetooth + watcher ADB) nunca derrubam a inicialização.
                mgr.port = 0
                mgr.start()
                mgr.stop()
            finally:
                p2p_mod.paths.P2P_FILE = old_file


class TestUpdater(unittest.TestCase):
    def test_version_compare_and_script(self):
        from lida_desktop import updater

        self.assertTrue(updater.is_newer("3.0.0-alfa.28", "3.0.0-alfa.27"))
        self.assertFalse(updater.is_newer("3.0.0-alfa.27", "3.0.0-alfa.27"))
        self.assertTrue(updater.is_newer("3.0.0", "3.0.0-alfa.99"))

        rel = updater.select_latest_release(
            [
                {"tag_name": "v3.0.0-alfa.26", "draft": False, "assets": []},
                {"tag_name": "v3.0.0-alfa.30", "draft": True, "assets": []},
                {
                    "tag_name": "v3.0.0-alfa.28",
                    "draft": False,
                    "assets": [
                        {"name": "Lida-Windows.zip", "browser_download_url": "https://github.com/std.zip"},
                        {"name": "Lida-Essential-Windows.zip", "browser_download_url": "https://github.com/ess.zip"},
                    ],
                },
            ]
        )
        self.assertEqual(rel["tag_name"], "v3.0.0-alfa.28")
        asset = updater.find_windows_asset(rel)
        self.assertEqual(asset["name"], "Lida-Essential-Windows.zip")

        self.assertEqual(updater.UPDATER_ZIP_NAME, "Lida-Essential-Windows_updater.zip")
        self.assertEqual(updater.UPDATER_DIR_NAME, "Lida-Essential-Windows_updater")

        ps1 = updater.build_windows_update_script(1234, r"C:\Apps\LidaEssential\Lida-Essential-Windows_updater\stage", r"C:\Apps\LidaEssential", "LidaEssential.exe", r"C:\Apps\LidaEssential\Lida-Essential-Windows_updater")
        self.assertIn("$targetPid = 1234", ps1)
        self.assertIn("robocopy.exe", ps1)
        self.assertIn("QtWebEngineProcess", ps1)
        self.assertIn("erro-atualizacao.txt", ps1)
        self.assertIn("explorer.exe", ps1)
        self.assertIn("Start-Process", ps1)


if __name__ == "__main__":
    unittest.main()
