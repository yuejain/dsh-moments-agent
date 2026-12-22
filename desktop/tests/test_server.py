"""HTTP 服务端到端测试（临时 127.0.0.1 端口 + 真实 HTTP server + urllib）。

全部使用 FakeWechatDriver，不启动真实微信、不访问外网、不点击桌面。
"""
from __future__ import annotations

if __package__ in (None, ""):
    import sys
    from pathlib import Path
    sys.path.insert(0, str(Path(__file__).resolve().parents[2]))

import json
import threading
import time
import unittest
from typing import Any
from desktop.config import MAX_BODY_BYTES
from desktop.tests.http_harness import ExecutorAppTestBase, HttpHarness, TOKEN, WRONG_TOKEN
from desktop.wechat_driver import FakeWechatDriver


class HealthStatusTest(ExecutorAppTestBase):
    def test_health_prepare_only(self) -> None:
        harness = self.make_harness()
        status, body = harness.http_json("GET", "/health")
        self.assertEqual(status, 200)
        self.assertTrue(body["ok"])
        self.assertEqual(body["version"], "0.1.0")
        self.assertTrue(body["wechatInstalled"])
        self.assertTrue(body["uiaAvailable"])  # FakeWechatDriver 模拟 UIA 可用
        self.assertFalse(body["allowPublish"])
        self.assertEqual(body["mode"], "PREPARE_ONLY")
        self.assertIn("禁止", body["message"])
        self.assertNotIn(TOKEN, json.dumps(body))

    def test_health_allow_publish_requires_approval_mode(self) -> None:
        harness = self.make_harness(allow_publish=True, mode="PREPARE_ONLY")
        _, body = harness.http_json("GET", "/health")
        self.assertFalse(body["allowPublish"])
        harness2 = self.make_harness(allow_publish=True, mode="APPROVAL_REQUIRED")
        _, body2 = harness2.http_json("GET", "/health")
        self.assertTrue(body2["allowPublish"])

    def test_wechat_status_shape(self) -> None:
        harness = self.make_harness()
        status, body = harness.http_json("GET", "/wechat/status")
        self.assertEqual(status, 200)
        self.assertTrue(body["ok"])
        expected_keys = {
            "running",
            "loggedIn",
            "accountId",
            "version",
            "interactive",
            "locked",
            "supported",
            "windowTitle",
            "dpiScale",
            "notes",
        }
        self.assertTrue(expected_keys.issubset(body.keys()), msg=str(body))
        self.assertTrue(body["running"])
        self.assertTrue(body["loggedIn"])
        self.assertEqual(body["accountId"], "wxid_fake_account")

    def test_status_not_running_is_reported(self) -> None:
        harness = self.make_harness(driver=FakeWechatDriver(running=False))
        _, body = harness.http_json("GET", "/wechat/status")
        self.assertTrue(body["ok"])
        self.assertFalse(body["running"])
        self.assertFalse(body["loggedIn"])


class AuthAndRoutingTest(ExecutorAppTestBase):
    def test_missing_token_rejected(self) -> None:
        harness = self.make_harness()
        response = harness.request("GET", "/health", token=None)
        self.assertEqual(response.status, 401)
        body = response.json()
        self.assertFalse(body["ok"])
        self.assertEqual(body["errorCode"], "UNAUTHORIZED")
        self.assertNotIn(TOKEN, response.text)

    def test_wrong_token_rejected_without_echo(self) -> None:
        harness = self.make_harness()
        response = harness.request("GET", "/health", token=WRONG_TOKEN)
        self.assertEqual(response.status, 401)
        self.assertEqual(response.json()["errorCode"], "UNAUTHORIZED")
        self.assertNotIn(WRONG_TOKEN, response.text)
        self.assertNotIn(TOKEN, response.text)

    def test_token_in_query_is_not_enough(self) -> None:
        harness = self.make_harness()
        response = harness.request("GET", f"/health?token={TOKEN}", token=None)
        self.assertEqual(response.status, 401)

    def test_unknown_endpoint_returns_404(self) -> None:
        harness = self.make_harness()
        status, body = harness.http_json("POST", "/unknown/endpoint", {})
        self.assertEqual(status, 404)
        self.assertFalse(body["ok"])
        self.assertEqual(body["errorCode"], "NOT_FOUND")

    def test_wrong_method_returns_405(self) -> None:
        harness = self.make_harness()
        response = harness.request("GET", "/moments/prepare", token=TOKEN)
        self.assertEqual(response.status, 405)
        self.assertEqual(response.json()["errorCode"], "METHOD_NOT_ALLOWED")
        self.assertIn("POST", response.headers.get("Allow", ""))
        response2 = harness.request("PUT", "/health", payload={})
        self.assertEqual(response2.status, 405)

    def test_non_json_body_rejected(self) -> None:
        harness = self.make_harness()
        response = harness.request("POST", "/moments/prepare", raw_body=b"not json")
        self.assertEqual(response.status, 200)
        self.assertEqual(response.json()["errorCode"], "BAD_REQUEST")
        response2 = harness.request("POST", "/moments/prepare", raw_body=b"[1,2,3]")
        self.assertEqual(response2.json()["errorCode"], "BAD_REQUEST")


class CancelEndpointTest(ExecutorAppTestBase):
    def test_cancel_idle_attempt(self) -> None:
        harness = self.make_harness()
        status, body = harness.http_json("POST", "/moments/cancel", {"attemptId": "att_unknown"})
        self.assertEqual(status, 200)
        self.assertTrue(body["ok"])
        self.assertTrue(body["cancelled"])

    def test_cancel_after_publish_is_rejected(self) -> None:
        harness = self.make_harness(mode="APPROVAL_REQUIRED", allow_publish=True)
        prepared, _ = harness.prepare_ok()
        _, published = harness.http_json("POST", "/moments/publish", harness.publish_payload(prepared))
        self.assertTrue(published["submitted"])
        _, body = harness.http_json("POST", "/moments/cancel", {"attemptId": prepared["attemptId"]})
        self.assertFalse(body["cancelled"])
        self.assertEqual(body["errorCode"], "ALREADY_SUBMITTED")

    def test_cancel_during_prepare(self) -> None:
        driver = FakeWechatDriver(delay_seconds=0.5, delay_stage="fill_text")
        harness = self.make_harness(driver=driver)
        payload = harness.prepare_payload(attempt_id="att_cancel")
        result: dict[str, Any] = {}

        def _run() -> None:
            result["prepare"] = harness.http_json("POST", "/moments/prepare", payload)

        thread = threading.Thread(target=_run, daemon=True)
        thread.start()
        deadline = time.monotonic() + 5
        while time.monotonic() < deadline:
            if harness.app.snapshot_summary()["activeKind"] == "prepare":
                break
            time.sleep(0.02)
        _, cancel_body = harness.http_json("POST", "/moments/cancel", {"attemptId": "att_cancel"})
        self.assertTrue(cancel_body["cancelled"])
        thread.join(timeout=10)
        self.assertFalse(thread.is_alive())
        _, body = result["prepare"]
        self.assertFalse(body["ok"])
        self.assertEqual(body["errorCode"], "CANCELLED")
        self.assertFalse(driver.clicked)


class HttpLimitsTest(ExecutorAppTestBase):
    def test_oversized_body_rejected_without_reading(self) -> None:
        harness = self.make_harness()
        request = (
            "POST /moments/prepare HTTP/1.1\r\n"
            f"Host: {harness.server.server_address[0]}:{harness.server.server_address[1]}\r\n"
            f"X-Moments-Token: {TOKEN}\r\n"
            f"Content-Length: {MAX_BODY_BYTES + 1024}\r\n"
            "Content-Type: application/json\r\n\r\n"
        ).encode("ascii")
        raw = harness.raw_http(request, timeout=10)
        self.assertIn(b" 200 ", raw.split(b"\r\n", 1)[0])
        self.assertIn(b"BAD_REQUEST", raw)
        self.assertNotIn(TOKEN.encode("ascii"), raw)


if __name__ == "__main__":
    unittest.main(verbosity=2)
