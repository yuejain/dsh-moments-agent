from __future__ import annotations

import hashlib
import json
import logging
import pathlib
import shutil
import socket
import tempfile
import threading
import unittest
import urllib.request
from typing import Any, Mapping
from desktop.config import ExecutorConfig
from desktop.server import create_server
from desktop.wechat_driver import FakeWechatDriver
from desktop.window_locator import solid_png


TOKEN = "0123456789abcdef" * 4  # 64 字符，满足 >=32 要求
WRONG_TOKEN = "ffffffffffffffff" * 4


def _silence_logs() -> None:
    # 测试不关心日志输出；同时避免千行 stderr 干扰结果。
    logging.getLogger("dsh_moments.desktop").setLevel(logging.CRITICAL + 10)


class HttpResponse:
    def __init__(self, status: int, headers: Mapping[str, str], body: bytes) -> None:
        self.status = status
        self.headers = dict(headers)
        self.body = body

    @property
    def text(self) -> str:
        return self.body.decode("utf-8", errors="replace")

    def json(self) -> dict[str, Any]:
        return json.loads(self.body.decode("utf-8"))


class HttpHarness:
    """在临时端口启动真实 HTTP server；每个测试结束必须 close()。"""

    def __init__(
        self,
        *,
        driver: FakeWechatDriver | None = None,
        mode: str = "PREPARE_ONLY",
        allow_publish: bool = False,
        supported_versions: tuple[str, ...] = ("4.1.10.27",),
        expected_account_id: str | None = None,
        max_images: int = 9,
        max_text_length: int = 2000,
        config_overrides: Mapping[str, Any] | None = None,
    ) -> None:
        _silence_logs()
        self.root = pathlib.Path(tempfile.mkdtemp(prefix="dsh-desktop-test-"))
        self.screenshot_dir = self.root / "screenshots"
        self.screenshot_dir.mkdir(parents=True, exist_ok=True)
        self.asset_root = self.root / "assets"
        self.asset_root.mkdir(parents=True, exist_ok=True)
        config_kwargs: dict[str, Any] = dict(
            host="127.0.0.1",
            port=0,
            mode=mode,
            allow_publish=allow_publish,
            token=TOKEN,
            screenshot_dir=str(self.screenshot_dir),
            asset_roots=(str(self.asset_root),),
            log_file=None,
            expected_account_id=expected_account_id,
            supported_versions=supported_versions,
            max_images=max_images,
            max_text_length=max_text_length,
            status_timeout=3.0,
            prepare_timeout=3.0,
            click_timeout=3.0,
            verify_timeout=2.0,
            screenshot_timeout=2.0,
        )
        if config_overrides:
            config_kwargs.update(config_overrides)
        self.config = ExecutorConfig(**config_kwargs)
        self.driver = driver if driver is not None else FakeWechatDriver()
        self.server, self.app = create_server(self.config, driver=self.driver, token=TOKEN)
        self.thread = threading.Thread(
            target=self.server.serve_forever,
            kwargs={"poll_interval": 0.02},
            name="desktop-test-server",
            daemon=True,
        )
        self.thread.start()
        host, port = self.server.server_address[0], self.server.server_address[1]
        self.base_url = f"http://{host}:{port}"
        self._asset_index = 0

    def close(self) -> None:
        try:
            self.server.shutdown()
            self.server.server_close()
        finally:
            self.thread.join(timeout=5)
            shutil.rmtree(self.root, ignore_errors=True)

    # -- 请求工具 ---------------------------------------------------------

    def request(
        self,
        method: str,
        path: str,
        payload: Mapping[str, Any] | None = None,
        *,
        token: str | None = TOKEN,
        raw_body: bytes | None = None,
        headers: Mapping[str, str] | None = None,
        timeout: float = 10.0,
    ) -> HttpResponse:
        data: bytes | None
        if raw_body is not None:
            data = raw_body
        elif payload is not None:
            data = json.dumps(payload, ensure_ascii=False).encode("utf-8")
        else:
            data = None
        request = urllib.request.Request(self.base_url + path, data=data, method=method)
        if token is not None:
            request.add_header("X-Moments-Token", token)
        if data is not None:
            request.add_header("Content-Type", "application/json; charset=utf-8")
        for key, value in (headers or {}).items():
            request.add_header(key, value)
        try:
            with urllib.request.urlopen(request, timeout=timeout) as response:
                return HttpResponse(response.status, dict(response.headers), response.read())
        except urllib.error.HTTPError as error:
            return HttpResponse(error.code, dict(error.headers), error.read())

    def http_json(
        self,
        method: str,
        path: str,
        payload: Mapping[str, Any] | None = None,
        **kwargs: Any,
    ) -> tuple[int, dict[str, Any]]:
        response = self.request(method, path, payload, **kwargs)
        return response.status, response.json()

    def raw_http(self, request_bytes: bytes, *, timeout: float = 10.0) -> bytes:
        """直接 socket 发送原始 HTTP 请求（用于超大 body 等测试）。"""
        host, port = self.server.server_address[0], self.server.server_address[1]
        with socket.create_connection((host, port), timeout=timeout) as sock:
            sock.settimeout(timeout)
            sock.sendall(request_bytes)
            chunks: list[bytes] = []
            while True:
                try:
                    chunk = sock.recv(65536)
                except socket.timeout:
                    break
                if not chunk:
                    break
                chunks.append(chunk)
            return b"".join(chunks)

    # -- 数据构造 ---------------------------------------------------------

    def make_asset(self, name: str | None = None, data: bytes | None = None) -> str:
        self._asset_index += 1
        filename = name or f"asset_{self._asset_index}.png"
        path = self.asset_root / filename
        path.write_bytes(data if data is not None else solid_png(3, 3, (10, 20, 30)))
        return str(path)

    def prepare_payload(
        self,
        *,
        attempt_id: str = "att_test_001",
        task_id: str = "task_test_001",
        text: str = "今天读了一本书，记录一点想法。",
        asset_count: int = 1,
        visibility: str = "PUBLIC",
        account_id: str | None = None,
        content_hash: str | None = None,
        screenshot_dir: str | None = None,
    ) -> dict[str, Any]:
        if account_id is None:
            account_id = self.driver.account_id or "wxid_fake_account"
        content = content_hash if content_hash is not None else hashlib.sha256(text.encode("utf-8")).hexdigest()
        return {
            "taskId": task_id,
            "attemptId": attempt_id,
            "text": text,
            "assetPaths": [self.make_asset() for _ in range(asset_count)],
            "visibility": visibility,
            "contentHash": content,
            "accountId": account_id,
            "screenshotDir": screenshot_dir or str(self.screenshot_dir),
        }

    def publish_payload(
        self,
        prepared: Mapping[str, Any],
        *,
        approval_id: str = "apr_test_001",
        content_hash: str | None = None,
        account_id: str | None = None,
    ) -> dict[str, Any]:
        return {
            "taskId": prepared["taskId"],
            "attemptId": prepared["attemptId"],
            "contentHash": content_hash or prepared["contentHash"],
            "accountId": account_id or prepared["accountId"],
            "approvalId": approval_id,
        }

    def prepare_ok(self, **kwargs: Any) -> tuple[dict[str, Any], dict[str, Any]]:
        payload = self.prepare_payload(**kwargs)
        status, body = self.http_json("POST", "/moments/prepare", payload)
        if status != 200 or not body.get("ok"):
            raise AssertionError(f"prepare 失败：status={status} body={body}")
        return payload, body


class ExecutorAppTestBase(unittest.TestCase):
    def make_harness(self, **kwargs: Any) -> HttpHarness:
        harness = HttpHarness(**kwargs)
        self.addCleanup(harness.close)
        return harness

    def assert_prepare_error(self, body: Mapping[str, Any], code: str) -> None:
        self.assertFalse(body.get("ok"), msg=str(body))
        self.assertFalse(body.get("prepared"), msg=str(body))
        self.assertEqual(body.get("errorCode"), code, msg=str(body))
