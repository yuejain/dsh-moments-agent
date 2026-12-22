"""Dispatch embedded panel requests to their feature handlers."""

from __future__ import annotations

import json
import os
import threading
import time
import urllib.error
import urllib.parse
import urllib.request

from client.webhost.desktop_routes import DesktopRoutes
from client.webhost.first_run import FIRST_RUN_PATH
from client.webhost.settings import change_publish_mode
from client.webhost.setup_routes import AUTO_CONFIGURE_PATH, SetupRoutes
from client.webhost.transport import HttpTransport


class Handler(DesktopRoutes, SetupRoutes, HttpTransport):
    def do_GET(self) -> None:  # noqa: N802
        if not self._is_loopback_request():
            self._send_error_json(403, "只允许本机访问")
            return
        path = self.path.split("?", 1)[0]
        if path.startswith("/proxy/"):
            self._proxy("GET", path)
            return
        if path == "/api/client/info":
            self._client_info()
            return
        if path == "/api/client/config":
            self._client_config()
            return
        if path == "/api/client/executor":
            self._executor_info()
            return
        if path == "/api/client/discovery":
            self._discover_environment()
            return
        if path == "/api/client/locate-controls":
            self._locate_controls()
            return
        if path == "/api/client/setup-state":
            self._setup_state()
            return
        if path == FIRST_RUN_PATH:
            self._first_run()
            return
        if path == AUTO_CONFIGURE_PATH:
            self._auto_configure_preview()
            return
        if path == "/api/client/ping":
            self.state.touch()
            self._send_json(200, {"ok": True, "time": time.time()})
            return
        self._serve_static(path)

    def do_POST(self) -> None:  # noqa: N802
        if not self._is_loopback_request():
            # A small unread POST body can cause Windows to reset the socket
            # before the browser receives our 403. Drain only bounded bodies.
            self._drain_rejected_body()
            self._send_error_json(403, "只允许本机访问")
            return
        path = self.path.split("?", 1)[0]
        self.state.touch()
        protected = {"/api/client/input-mode", "/api/client/publish-mode", "/api/client/open-data",
                     "/api/client/shutdown"}
        if path in protected and self.headers.get("X-Requested-With") != "DSHMomentsClient":
            self._drain_rejected_body()
            self._send_error_json(403, "缺少本机客户端标记")
            return
        try:
            if path == "/api/client/input-mode":
                self._save_input_mode()
                return
            if path == "/api/client/publish-mode":
                payload = json.loads(self._read_body().decode("utf-8") or "{}")
                if not isinstance(payload, dict):
                    raise ValueError("请求体必须是对象")
                try:
                    result = change_publish_mode(self.state, payload)
                except urllib.error.HTTPError as exc:
                    body = json.loads(exc.read().decode("utf-8") or "{}")
                    self._send_error_json(exc.code, body.get("message", "请先重载新版 DSH 插件"))
                    return
                except (OSError, urllib.error.URLError) as exc:
                    self._send_error_json(502, "模式同步失败，执行器已保持仅准备；请检查插件并刷新后重试")
                    return
                self._send_json(200, {"ok": True, "data": result})
                return
            if path.startswith("/proxy/"):
                self._proxy("POST", path)
                return
            if path == "/api/client/config":
                self._save_client_config()
                return
            if path == "/api/client/setup-state":
                self._save_setup_state()
                return
            if path == AUTO_CONFIGURE_PATH:
                self._auto_configure_post()
                return
            if path == "/api/client/open-data":
                os.startfile(str(self.state.data_dir))  # type: ignore[attr-defined]
                self._send_json(200, {"ok": True, "message": "已打开数据目录"})
                return
            if path == "/api/client/shutdown":
                self._send_json(200, {"ok": True, "message": "客户端正在退出"})
                threading.Thread(target=self._stop_server, daemon=True).start()
                return
            self._send_error_json(404, "未知端点")
        except ValueError as exc:
            self._send_error_json(400, str(exc))
        except Exception as exc:  # pragma: no cover - 防御
            self._send_error_json(500, f"客户端内部错误：{type(exc).__name__}")

    def _stop_server(self) -> None:
        time.sleep(0.3)
        self.state.stopping.set()
        self.state.server.shutdown()
