from __future__ import annotations

import pathlib
import threading
import time
from typing import Any
from desktop.tests.http_harness import ExecutorAppTestBase
from desktop.wechat_driver import FakeWechatDriver


class PrepareEndpointTest(ExecutorAppTestBase):
    def test_prepare_success_preview_and_no_publish_click(self) -> None:
        harness = self.make_harness()
        payload, body = harness.prepare_ok()
        self.assertTrue(body["prepared"])
        self.assertTrue(body["textMatched"])
        self.assertEqual(body["imageCount"], 1)
        self.assertIsNone(body["errorCode"])
        screenshot = pathlib.Path(body["screenshotPath"])
        self.assertTrue(screenshot.is_file())
        self.assertEqual(screenshot.parent.resolve(), harness.screenshot_dir.resolve())
        self.assertFalse(harness.driver.clicked)
        self.assertNotIn("click_publish", harness.driver.calls)
        self.assertLess(
            harness.driver.calls.index("read_back"),
            harness.driver.calls.index("set_visibility"),
        )

        # 预览返回真实 PNG 字节
        response = harness.request("GET", f"/moments/preview/{payload['attemptId']}")
        self.assertEqual(response.status, 200)
        self.assertEqual(response.headers.get("Content-Type"), "image/png")
        self.assertTrue(response.body.startswith(b"\x89PNG\r\n\x1a\n"))

    def test_prepare_preview_missing_returns_404(self) -> None:
        harness = self.make_harness()
        status, body = harness.http_json("GET", "/moments/preview/att_missing")
        self.assertEqual(status, 404)
        self.assertEqual(body["errorCode"], "PREVIEW_NOT_FOUND")

    def test_prepare_validation_errors(self) -> None:
        harness = self.make_harness()
        base = harness.prepare_payload()
        cases: list[tuple[str, dict[str, Any]]] = []

        missing_task = dict(base)
        missing_task.pop("taskId")
        cases.append(("缺少 taskId", missing_task))

        bad_hash = dict(base, contentHash="xyz")
        cases.append(("contentHash 非法", bad_hash))

        bad_visibility = dict(base, visibility="FRIENDS")
        cases.append(("visibility 非法", bad_visibility))

        too_long_text = dict(base, text="很" * 2001)
        cases.append(("正文过长", too_long_text))

        too_many_assets = dict(base, assetPaths=[harness.make_asset() for _ in range(10)])
        cases.append(("图片过多", too_many_assets))

        outside_asset = dict(base, assetPaths=[str(harness.root / "outside.png")])
        cases.append(("素材越界", outside_asset))

        outside_screenshot = dict(base, screenshotDir=str(harness.root / "elsewhere"))
        cases.append(("截图目录越界", outside_screenshot))

        bad_asset_type = dict(base, assetPaths=[""])
        cases.append(("素材类型非法", bad_asset_type))

        for name, payload in cases:
            with self.subTest(case=name):
                status, body = harness.http_json("POST", "/moments/prepare", payload)
                self.assertEqual(status, 200, msg=name)
                self.assertEqual(body["errorCode"], "BAD_REQUEST", msg=f"{name}: {body}")

    def test_prepare_failure_codes(self) -> None:
        cases = [
            ("WECHAT_NOT_RUNNING", FakeWechatDriver(running=False)),
            ("WECHAT_NOT_LOGGED_IN", FakeWechatDriver(logged_in=False)),
            ("INTERACTIVE_DESKTOP_UNAVAILABLE", FakeWechatDriver(interactive=False)),
            ("INTERACTIVE_DESKTOP_UNAVAILABLE", FakeWechatDriver(locked=True)),
            ("WINDOW_NOT_FOUND", FakeWechatDriver(window_found=False)),
            ("UPLOAD_FAILED", FakeWechatDriver(upload_fail=True)),
            ("CONTENT_CHANGED", FakeWechatDriver(text_match=False)),
            ("CONTENT_CHANGED", FakeWechatDriver(text_match=False, text_override="完全不同的正文")),
            ("WINDOW_NOT_FOUND", FakeWechatDriver(screenshot_fail=True)),
            ("CLIENT_VERSION_UNSUPPORTED", FakeWechatDriver(supported=False)),
            ("ACCOUNT_MISMATCH", FakeWechatDriver(account_id="wxid_actual")),
        ]
        for expected_code, driver in cases:
            with self.subTest(code=expected_code, driver=repr(driver)):
                harness = self.make_harness(driver=driver)
                request_account = "wxid_fake_account"
                if driver.account_id != "wxid_fake_account":
                    request_account = "wxid_other"
                payload = harness.prepare_payload(account_id=request_account)
                _, body = harness.http_json("POST", "/moments/prepare", payload)
                self.assert_prepare_error(body, expected_code)
                self.assertFalse(driver.clicked)

    def test_prepare_without_uia_returns_desktop_unsupported(self) -> None:
        class NoUiaDriver(FakeWechatDriver):
            @property
            def uia_available(self) -> bool:
                return False

        driver = NoUiaDriver()
        harness = self.make_harness(driver=driver)
        payload = harness.prepare_payload()
        _, body = harness.http_json("POST", "/moments/prepare", payload)
        self.assert_prepare_error(body, "DESKTOP_UNSUPPORTED")

    def test_prepare_invalid_attempt_id_rejected(self) -> None:
        harness = self.make_harness()
        payload = harness.prepare_payload(attempt_id="../escape")
        _, body = harness.http_json("POST", "/moments/prepare", payload)
        self.assert_prepare_error(body, "BAD_REQUEST")

    def test_executor_busy(self) -> None:
        driver = FakeWechatDriver(delay_seconds=0.6, delay_stage="fill_text")
        harness = self.make_harness(driver=driver)
        first_payload = harness.prepare_payload(attempt_id="att_first")
        results: dict[str, Any] = {}

        def _first() -> None:
            results["first"] = harness.http_json("POST", "/moments/prepare", first_payload)

        thread = threading.Thread(target=_first, daemon=True)
        thread.start()
        deadline = time.monotonic() + 5
        while time.monotonic() < deadline:
            if harness.app.snapshot_summary()["activeKind"] == "prepare":
                break
            time.sleep(0.02)
        second_payload = harness.prepare_payload(attempt_id="att_second")
        _, busy = harness.http_json("POST", "/moments/prepare", second_payload)
        self.assertEqual(busy["errorCode"], "EXECUTOR_BUSY")
        thread.join(timeout=10)
        self.assertFalse(thread.is_alive())
        self.assertTrue(results["first"][1]["ok"], msg=str(results["first"][1]))
