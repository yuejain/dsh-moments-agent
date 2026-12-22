from __future__ import annotations

import json
import shutil
import tempfile
import threading
import time
import unittest
import urllib.error
import urllib.request
from http.server import BaseHTTPRequestHandler, ThreadingHTTPServer
from pathlib import Path
from types import SimpleNamespace
from unittest.mock import Mock, patch

from client import server as client_server
from client.webhost import first_run, settings


TOKEN = "test-token-" + "a" * 40


class FakeAdminHandler(BaseHTTPRequestHandler):
    token_seen = None
    requests: list[tuple[str, str, bytes]] = []

    def log_message(self, *_args):  # noqa: D401
        return

    def _json(self, status: int, payload: dict):
        raw = json.dumps(payload).encode()
        self.send_response(status)
        self.send_header("Content-Type", "application/json")
        self.send_header("Content-Length", str(len(raw)))
        self.end_headers()
        self.wfile.write(raw)

    def do_GET(self):  # noqa: N802
        FakeAdminHandler.token_seen = self.headers.get("X-Moments-Token")
        FakeAdminHandler.requests.append(("GET", self.path, b""))
        if self.path == "/api/health":
            self._json(200, {"ok": True, "data": {"status": "ok"}, "tokenSeen": bool(FakeAdminHandler.token_seen)})
        elif self.path == "/api/image":
            raw = b"\x89PNG\r\n\x1a\nfake"
            self.send_response(200)
            self.send_header("Content-Type", "image/png")
            self.send_header("Content-Length", str(len(raw)))
            self.end_headers()
            self.wfile.write(raw)
        elif self.path == "/api/error":
            self._json(500, {"ok": False, "message": "fake business error", "errorCode": "FAKE"})
        else:
            self._json(404, {"ok": False})

    def do_POST(self):  # noqa: N802
        FakeAdminHandler.token_seen = self.headers.get("X-Moments-Token")
        length = int(self.headers.get("Content-Length", "0"))
        body = self.rfile.read(length)
        FakeAdminHandler.requests.append(("POST", self.path, body))
        if self.path == "/api/echo":
            self._json(200, {"ok": True, "body": body.decode("utf-8"), "token": bool(FakeAdminHandler.token_seen)})
        else:
            self._json(404, {"ok": False})

    def do_PATCH(self):  # noqa: N802
        FakeAdminHandler.token_seen = self.headers.get("X-Moments-Token")
        length = int(self.headers.get("Content-Length", "0"))
        body = self.rfile.read(length)
        FakeAdminHandler.requests.append(("PATCH", self.path, body))
        if self.path == "/api/error":
            self._json(500, {"ok": False, "message": "fake business error", "errorCode": "FAKE"})
        elif self.path.startswith("/api/chat-memory/members/"):
            self._json(200, {"ok": True, "data": {"impressionId": self.path.rsplit("/", 1)[-1],
                                                  "body": json.loads(body or b"{}"),
                                                  "tokenSeen": bool(FakeAdminHandler.token_seen)}})
        else:
            self._json(404, {"ok": False})

    def do_DELETE(self):  # noqa: N802
        FakeAdminHandler.token_seen = self.headers.get("X-Moments-Token")
        FakeAdminHandler.requests.append(("DELETE", self.path, b""))
        if self.path == "/api/error":
            self._json(500, {"ok": False, "message": "fake business error", "errorCode": "FAKE"})
        elif self.path.startswith(("/api/chat-memory/", "/api/memories/")):
            self._json(200, {"ok": True, "data": {"deleted": True, "tokenSeen": bool(FakeAdminHandler.token_seen)}})
        else:
            self._json(404, {"ok": False})


def http_json(url: str, method: str = "GET", body: dict | None = None, headers: dict | None = None):
    data = None if body is None else json.dumps(body).encode()
    request = urllib.request.Request(url, data=data, method=method)
    request.add_header("Content-Type", "application/json")
    for key, value in (headers or {}).items():
        request.add_header(key, value)
    try:
        with urllib.request.urlopen(request, timeout=10) as response:
            return response.status, dict(response.headers), response.read()
    except urllib.error.HTTPError as error:
        return error.code, dict(error.headers), error.read()


def http_raw_json(url: str, raw_body: bytes, headers: dict | None = None):
    """发送未经过 json.dumps 的原始 body，用于验证非法 JSON 的 400 映射。"""
    request = urllib.request.Request(url, data=raw_body, method="POST")
    request.add_header("Content-Type", "application/json")
    request.add_header("X-Requested-With", "DSHMomentsClient")
    for key, value in (headers or {}).items():
        request.add_header(key, value)
    try:
        with urllib.request.urlopen(request, timeout=10) as response:
            return response.status, response.read()
    except urllib.error.HTTPError as error:
        return error.code, error.read()


# -- 自动配置端点用的假模块：完全替换 client.auto_configure，不触真实文件/网络 ----------

AUTO_CONFIGURE_BACKUP = "C:/Users/example/.dsh/profiles/desktop/cordis.patch.yml.20261025-181000.bak"


def auto_configure_plan(*, backup_path=None, errors=None):
    return SimpleNamespace(
        profile="desktop",
        patchPath="C:/Users/example/.dsh/profiles/desktop/cordis.patch.yml",
        existed=True,
        block="- id: dsh-moments-agent\n  name: dsh-moments-agent\n  config:\n    publishMode: PREPARE_ONLY",
        changedFields=["publishMode", "dataDir"],
        detected={
            "pluginPath": "D:/dsh插插/dsh-moments-agent",
            "dataDir": "D:/dsh插插/dsh-moments-agent/data",
            "readerBaseUrl": "http://127.0.0.1:5031",
            "hookBaseUrl": "http://127.0.0.1:30001",
            "account": "wxid_abcdef***",
            "provider": "deepseek-account",
            "model": "deepseek-flash",
        },
        warnings=["未检测到 WeChatAgent，账号留空"],
        errors=list(errors or []),
        backupPath=backup_path,
    )


def auto_configure_summary(plan):
    return {
        "profile": plan.profile,
        "patchPath": plan.patchPath,
        "existed": plan.existed,
        "block": plan.block,
        "changedFields": list(plan.changedFields),
        "detected": dict(plan.detected),
        "warnings": list(plan.warnings),
        "errors": list(plan.errors),
        "backupPath": plan.backupPath,
    }


def fake_auto_configure_module(*, plan=None, applied_plan=None, build_error=None, apply_error=None,
                               applied_summary_backup=None):
    """模拟 client.auto_configure：build_plan/apply_plan/public_summary 全部可断言。"""
    plan = plan if plan is not None else auto_configure_plan()
    applied_plan = applied_plan if applied_plan is not None else auto_configure_plan(backup_path=AUTO_CONFIGURE_BACKUP)
    build_plan = Mock(return_value=plan, side_effect=build_error)
    apply_plan = Mock(return_value=applied_plan, side_effect=apply_error)

    def public_summary(target):
        if target is applied_plan:
            summary = auto_configure_summary(applied_plan)
            if applied_summary_backup is not None:
                summary["backupPath"] = applied_summary_backup
            return summary
        return auto_configure_summary(plan)

    return SimpleNamespace(
        build_plan=build_plan,
        apply_plan=apply_plan,
        public_summary=Mock(side_effect=public_summary),
        applied_plan=applied_plan,
    )


class WebServerTestBase(unittest.TestCase):
    # 每个用例独立的配置/教程进度路径：绝不读写真实 client 配置，也不让用例互相污染。
    def setUp(self):
        self.case_dir = Path(tempfile.mkdtemp(prefix="case-", dir=str(self.tmp)))
        self._state_backup = (
            self.state.admin_url, self.state.token_file, self.state.data_dir, self.state.executor,
        )
        self._patchers = [
            patch.object(settings, "CONFIG_PATH", self.case_dir / "moments-client.json"),
            patch.object(settings, "SETUP_STATE_PATH", self.case_dir / "setup-state.json"),
        ]
        for patcher in self._patchers:
            patcher.start()
        first_run._first_run_detection.reset()

    def tearDown(self):
        for patcher in reversed(self._patchers):
            patcher.stop()
        self.state.admin_url, self.state.token_file, self.state.data_dir, self.state.executor = self._state_backup
        first_run._first_run_detection.reset()
        shutil.rmtree(self.case_dir, ignore_errors=True)

    def _write_setup_state(self, completed: bool):
        client_server.save_setup_state(
            {"version": 1, "completed": completed, "completedAt": None, "steps": {}}
        )

    def _write_client_config_file(self):
        settings.save_settings(
            "http://127.0.0.1:18766", str(self.tmp / "admin-token.txt"), str(self.tmp)
        )

    @classmethod
    def setUpClass(cls):
        # 注意：DSH 自带 Python 的默认 tempfile 目录在沙箱下可能 ACL 受限，
        # 因此测试临时目录放在仓库内（不依赖系统临时目录）。
        cls.tmp = Path(tempfile.mkdtemp(prefix=".tmp-web-test-", dir=Path(__file__).parent))
        cls.token_file = cls.tmp / "admin-token.txt"
        cls.token_file.write_text(TOKEN, encoding="utf-8")
        cls.web_root = cls.tmp / "web"
        cls.web_root.mkdir()
        (cls.web_root / "index.html").write_text("<!doctype html><title>client</title><h1>ok</h1>", encoding="utf-8")
        (cls.web_root / "app.js").write_text("console.log('ok')", encoding="utf-8")

        cls.admin = ThreadingHTTPServer(("127.0.0.1", 0), FakeAdminHandler)
        cls.admin_thread = threading.Thread(target=cls.admin.serve_forever, daemon=True)
        cls.admin_thread.start()

        original_web_root = settings.WEB_ROOT
        original_config = settings.CONFIG_PATH
        original_setup = settings.SETUP_STATE_PATH
        settings.WEB_ROOT = cls.web_root
        settings.CONFIG_PATH = cls.tmp / "moments-client.json"
        settings.SETUP_STATE_PATH = cls.tmp / "setup-state.json"
        cls.addClassCleanup(lambda: setattr(settings, "WEB_ROOT", original_web_root))
        cls.addClassCleanup(lambda: setattr(settings, "CONFIG_PATH", original_config))
        cls.addClassCleanup(lambda: setattr(settings, "SETUP_STATE_PATH", original_setup))

        cls.server = client_server.ClientServer(("127.0.0.1", 0), client_server.Handler)
        port = cls.server.server_address[1]
        cls.base = f"http://127.0.0.1:{port}"
        cls.state = client_server.ClientState(
            f"http://127.0.0.1:{cls.admin.server_address[1]}",
            str(cls.token_file),
            str(cls.tmp),
            cls.server,
        )
        client_server.Handler.state = cls.state
        cls.thread = threading.Thread(target=cls.server.serve_forever, daemon=True)
        cls.thread.start()
        time.sleep(0.15)

    @classmethod
    def tearDownClass(cls):
        cls.server.shutdown()
        cls.server.server_close()
        cls.admin.shutdown()
        cls.admin.server_close()
        import shutil

        shutil.rmtree(cls.tmp, ignore_errors=True)
