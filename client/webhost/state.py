"""State shared by the embedded server and its handlers."""

from __future__ import annotations

import os
import threading
import time
from http.server import ThreadingHTTPServer
from pathlib import Path

from client.webhost import settings
from client.webhost.panel_assets import PanelAssets


class ClientState:
    def __init__(self, admin_url: str, token_file: str, data_dir: str, server: "ThreadingHTTPServer") -> None:
        self.admin_url = admin_url.rstrip("/")
        self.token_file = Path(token_file)
        self.data_dir = Path(data_dir)
        self.server = server
        self.started_at = time.time()
        self.last_ping = 0.0
        self.ping_seen = False
        self.stopping = threading.Event()
        self.lock = threading.Lock()
        self.executor = None
        self.panel_assets = PanelAssets(settings.WEB_ROOT)

    def token(self) -> str | None:
        try:
            value = self.token_file.read_text(encoding="utf-8").strip()
        except OSError:
            return None
        return value or None

    def touch(self) -> None:
        with self.lock:
            self.last_ping = time.time()
            self.ping_seen = True


class ClientServer(ThreadingHTTPServer):
    daemon_threads = True
    allow_reuse_address = os.name != "nt"
