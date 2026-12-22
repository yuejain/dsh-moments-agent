from __future__ import annotations

import pathlib
from typing import Any
from desktop.tests.http_harness import ExecutorAppTestBase, HttpHarness
from desktop.wechat_driver import FakeWechatDriver


class PublishEndpointTest(ExecutorAppTestBase):
    def _harness(self, **kwargs: Any) -> HttpHarness:
        kwargs.setdefault("mode", "APPROVAL_REQUIRED")
        kwargs.setdefault("allow_publish", True)
        return self.make_harness(**kwargs)

    def test_publish_disabled_in_prepare_only(self) -> None:
        harness = self.make_harness(mode="PREPARE_ONLY", allow_publish=False)
        prepared, _ = harness.prepare_ok()
        _, body = harness.http_json("POST", "/moments/publish", harness.publish_payload(prepared))
        self.assertFalse(body["ok"])
        self.assertFalse(body["submitted"])
        self.assertEqual(body["errorCode"], "PUBLISH_MODE_DISABLED")
        self.assertFalse(harness.driver.clicked)

    def test_publish_disabled_without_allow_publish_flag(self) -> None:
        harness = self.make_harness(mode="APPROVAL_REQUIRED", allow_publish=False)
        prepared, _ = harness.prepare_ok()
        _, body = harness.http_json("POST", "/moments/publish", harness.publish_payload(prepared))
        self.assertEqual(body["errorCode"], "PUBLISH_MODE_DISABLED")
        self.assertEqual(harness.driver.click_count, 0)

    def test_allow_publish_but_prepare_only_mode_still_disabled(self) -> None:
        harness = self.make_harness(mode="PREPARE_ONLY", allow_publish=True)
        prepared, _ = harness.prepare_ok()
        _, body = harness.http_json("POST", "/moments/publish", harness.publish_payload(prepared))
        self.assertEqual(body["errorCode"], "PUBLISH_MODE_DISABLED")
        self.assertFalse(harness.driver.clicked)

    def test_publish_requires_approval_id(self) -> None:
        harness = self._harness()
        prepared, _ = harness.prepare_ok()
        payload = harness.publish_payload(prepared, approval_id="")
        _, body = harness.http_json("POST", "/moments/publish", payload)
        self.assertEqual(body["errorCode"], "APPROVAL_REQUIRED")
        self.assertFalse(body["submitted"])
        self.assertEqual(harness.driver.click_count, 0)

    def test_publish_success_and_verify_endpoint(self) -> None:
        harness = self._harness()
        prepared, _ = harness.prepare_ok()
        status, body = harness.http_json("POST", "/moments/publish", harness.publish_payload(prepared))
        self.assertEqual(status, 200)
        self.assertTrue(body["ok"], msg=str(body))
        self.assertTrue(body["submitted"])
        self.assertTrue(body["verified"])
        self.assertFalse(body["uncertain"])
        self.assertIsNone(body["errorCode"])
        self.assertTrue(harness.driver.clicked)
        self.assertEqual(harness.driver.click_count, 1)
        verification = body["verification"]
        self.assertTrue(verification["verified"])
        self.assertEqual(verification["visibleText"], prepared["text"])
        self.assertEqual(verification["imageCount"], 1)
        self.assertTrue(pathlib.Path(verification["evidencePath"]).is_file())

        status2, stored = harness.http_json("GET", f"/moments/verify/{prepared['attemptId']}")
        self.assertEqual(status2, 200)
        self.assertTrue(stored["verified"])

        # 重复 publish 不得再次点击
        _, duplicate = harness.http_json("POST", "/moments/publish", harness.publish_payload(prepared))
        self.assertEqual(duplicate["errorCode"], "ALREADY_SUBMITTED")
        self.assertTrue(duplicate["submitted"])
        self.assertEqual(harness.driver.click_count, 1)

    def test_publish_unknown_verify_record(self) -> None:
        harness = self._harness()
        status, body = harness.http_json("GET", "/moments/verify/att_never")
        self.assertEqual(status, 404)
        self.assertFalse(body["ok"])

    def test_publish_without_prepare_rejected(self) -> None:
        harness = self._harness()
        payload = {
            "taskId": "task_x",
            "attemptId": "att_x",
            "contentHash": "a" * 64,
            "accountId": "wxid_fake_account",
            "approvalId": "apr_x",
        }
        _, body = harness.http_json("POST", "/moments/publish", payload)
        self.assertEqual(body["errorCode"], "BAD_REQUEST")
        self.assertEqual(harness.driver.click_count, 0)

    def test_publish_content_changed_before_click(self) -> None:
        harness = self._harness()
        prepared, _ = harness.prepare_ok()
        harness.driver.text_match = False
        harness.driver.text_override = "内容已经被其他操作修改"
        _, body = harness.http_json("POST", "/moments/publish", harness.publish_payload(prepared))
        self.assertEqual(body["errorCode"], "CONTENT_CHANGED")
        self.assertFalse(body["submitted"])
        self.assertEqual(harness.driver.click_count, 0)

    def test_publish_hash_mismatch(self) -> None:
        harness = self._harness()
        prepared, _ = harness.prepare_ok()
        payload = harness.publish_payload(prepared, content_hash="b" * 64)
        _, body = harness.http_json("POST", "/moments/publish", payload)
        self.assertEqual(body["errorCode"], "CONTENT_CHANGED")
        self.assertEqual(harness.driver.click_count, 0)

    def test_publish_account_mismatch(self) -> None:
        harness = self._harness()
        prepared, _ = harness.prepare_ok()
        payload = harness.publish_payload(prepared, account_id="wxid_other")
        _, body = harness.http_json("POST", "/moments/publish", payload)
        self.assertEqual(body["errorCode"], "ACCOUNT_MISMATCH")
        self.assertFalse(body["submitted"])
        self.assertEqual(harness.driver.click_count, 0)

    def test_publish_task_mismatch(self) -> None:
        harness = self._harness()
        prepared, _ = harness.prepare_ok()
        payload = harness.publish_payload(prepared)
        payload["taskId"] = "task_other"
        _, body = harness.http_json("POST", "/moments/publish", payload)
        self.assertEqual(body["errorCode"], "BAD_REQUEST")
        self.assertEqual(harness.driver.click_count, 0)

    def test_publish_click_timeout_is_uncertain_and_not_retried(self) -> None:
        driver = FakeWechatDriver(publish_outcome="click_timeout")
        harness = self._harness(driver=driver)
        prepared, _ = harness.prepare_ok()
        _, body = harness.http_json("POST", "/moments/publish", harness.publish_payload(prepared))
        self.assertFalse(body["ok"])
        self.assertTrue(body["submitted"])
        self.assertTrue(body["uncertain"])
        self.assertEqual(body["errorCode"], "UNCERTAIN")
        self.assertEqual(driver.click_count, 1)
        self.assertEqual(driver.verify_count, 0)
        _, second = harness.http_json("POST", "/moments/publish", harness.publish_payload(prepared))
        self.assertEqual(second["errorCode"], "ALREADY_SUBMITTED")
        self.assertEqual(driver.click_count, 1)

    def test_publish_verify_uncertain(self) -> None:
        driver = FakeWechatDriver(publish_outcome="uncertain")
        harness = self._harness(driver=driver)
        prepared, _ = harness.prepare_ok()
        _, body = harness.http_json("POST", "/moments/publish", harness.publish_payload(prepared))
        self.assertTrue(body["submitted"])
        self.assertTrue(body["uncertain"])
        self.assertEqual(body["errorCode"], "UNCERTAIN")
        self.assertEqual(driver.click_count, 1)
        self.assertEqual(driver.verify_count, 1)

    def test_publish_verify_exception_is_uncertain(self) -> None:
        driver = FakeWechatDriver(publish_outcome="verify_error")
        harness = self._harness(driver=driver)
        prepared, _ = harness.prepare_ok()
        _, body = harness.http_json("POST", "/moments/publish", harness.publish_payload(prepared))
        self.assertTrue(body["submitted"])
        self.assertTrue(body["uncertain"])
        self.assertEqual(body["errorCode"], "UNCERTAIN")
        self.assertEqual(driver.click_count, 1)
        self.assertEqual(driver.verify_count, 1)

    def test_publish_click_error_before_submit(self) -> None:
        driver = FakeWechatDriver(publish_outcome="click_error")
        harness = self._harness(driver=driver)
        prepared, _ = harness.prepare_ok()
        _, body = harness.http_json("POST", "/moments/publish", harness.publish_payload(prepared))
        self.assertFalse(body["submitted"])
        self.assertFalse(body["uncertain"])
        self.assertEqual(body["errorCode"], "WINDOW_BLOCKED")
        self.assertEqual(driver.click_count, 1)

    def test_publish_after_cancel_rejected(self) -> None:
        harness = self._harness()
        prepared, _ = harness.prepare_ok()
        _, cancel_body = harness.http_json("POST", "/moments/cancel", {"attemptId": prepared["attemptId"]})
        self.assertTrue(cancel_body["cancelled"])
        _, body = harness.http_json("POST", "/moments/publish", harness.publish_payload(prepared))
        self.assertEqual(body["errorCode"], "CANCELLED")
        self.assertFalse(body["submitted"])
        self.assertEqual(harness.driver.click_count, 0)
