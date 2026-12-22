from __future__ import annotations

import pathlib
from desktop.tests.http_harness import HttpHarness
from desktop.geometry_driver import DeleteOutcome
from desktop.tests.geometry_fixtures import GeometryTestBase
from desktop.wechat_driver import FakeWechatDriver
from desktop.window_locator import solid_png


class StubGeometryDriver(FakeWechatDriver):
    """只用于 server 端点测试的几何驱动 stub（不进行任何 GUI 操作）。"""

    def __init__(self, **kwargs) -> None:
        super().__init__(**kwargs)
        self.delete_calls: list[tuple[str, str | None]] = []

    @property
    def driver_kind(self) -> str:
        return "geometry"

    @property
    def requires_uia(self) -> bool:
        return False

    @property
    def supports_delete(self) -> bool:
        return True

    @property
    def ocr_available(self) -> bool:
        return True

    @property
    def admin_privilege(self) -> bool:
        return True

    def delete_published(self, expected_text, *, evidence_path=None, timeout=None):  # type: ignore[no-untyped-def]
        self.delete_calls.append((expected_text, evidence_path))
        if evidence_path:
            pathlib.Path(evidence_path).parent.mkdir(parents=True, exist_ok=True)
            pathlib.Path(evidence_path).write_bytes(solid_png(2, 2))
        return DeleteOutcome(
            deleted=True,
            uncertain=False,
            error_code=None,
            message="stub 删除成功",
            evidence_path=evidence_path,
        )


class DeleteEndpointTest(GeometryTestBase):
    def make_http_harness(self, *, driver, geometry_allow_publish=True) -> HttpHarness:
        harness = HttpHarness(
            driver=driver,
            mode="APPROVAL_REQUIRED",
            allow_publish=True,
            config_overrides={
                "driver": "geometry",
                "geometry_allow_publish": geometry_allow_publish,
                "expected_account_id": "wxid_fake_account",
                "trusted_account_source": "wechatagent",
            },
        )
        self.addCleanup(harness.close)
        return harness

    def test_status_exposes_driver_and_capabilities(self):
        driver = StubGeometryDriver()
        harness = self.make_http_harness(driver=driver)
        _, status = harness.http_json("GET", "/wechat/status")
        self.assertEqual(status["driver"], "geometry")
        self.assertTrue(status["ocrAvailable"])
        self.assertTrue(status["adminPrivilege"])
        self.assertEqual(status["maxRetries"], 1)
        _, health = harness.http_json("GET", "/health")
        self.assertEqual(health["driver"], "geometry")
        self.assertTrue(health["ocrAvailable"])

    def test_delete_success_after_publish(self):
        driver = StubGeometryDriver()
        harness = self.make_http_harness(driver=driver)
        prepared, _ = harness.prepare_ok()
        _, published = harness.http_json("POST", "/moments/publish", harness.publish_payload(prepared))
        self.assertTrue(published["submitted"], msg=str(published))
        delete_payload = {
            "taskId": prepared["taskId"],
            "attemptId": prepared["attemptId"],
            "contentHash": prepared["contentHash"],
            "accountId": prepared["accountId"],
            "expectedText": prepared["text"],
        }
        _, body = harness.http_json("POST", "/moments/delete", delete_payload)
        self.assertTrue(body["ok"], msg=str(body))
        self.assertTrue(body["deleted"])
        self.assertFalse(body["uncertain"])
        self.assertTrue(driver.delete_calls)
        self.assertTrue(pathlib.Path(body["screenshotPath"]).is_file())

    def test_delete_requires_geometry_driver(self):
        harness = HttpHarness(driver=FakeWechatDriver(), mode="APPROVAL_REQUIRED", allow_publish=True)
        self.addCleanup(harness.close)
        prepared, _ = harness.prepare_ok()
        _, body = harness.http_json(
            "POST",
            "/moments/delete",
            {
                "taskId": prepared["taskId"],
                "attemptId": prepared["attemptId"],
                "contentHash": prepared["contentHash"],
                "accountId": prepared["accountId"],
                "expectedText": prepared["text"],
            },
        )
        self.assertEqual(body["errorCode"], "DESKTOP_UNSUPPORTED")

    def test_delete_requires_geometry_publish_permission(self):
        driver = StubGeometryDriver()
        harness = self.make_http_harness(driver=driver, geometry_allow_publish=False)
        prepared, _ = harness.prepare_ok()
        _, body = harness.http_json(
            "POST",
            "/moments/delete",
            {
                "taskId": prepared["taskId"],
                "attemptId": prepared["attemptId"],
                "contentHash": prepared["contentHash"],
                "accountId": prepared["accountId"],
                "expectedText": prepared["text"],
            },
        )
        self.assertEqual(body["errorCode"], "PUBLISH_MODE_DISABLED")

    def test_delete_rejects_wrong_expected_text(self):
        driver = StubGeometryDriver()
        harness = self.make_http_harness(driver=driver)
        prepared, _ = harness.prepare_ok()
        harness.http_json("POST", "/moments/publish", harness.publish_payload(prepared))
        _, body = harness.http_json(
            "POST",
            "/moments/delete",
            {
                "taskId": prepared["taskId"],
                "attemptId": prepared["attemptId"],
                "contentHash": prepared["contentHash"],
                "accountId": prepared["accountId"],
                "expectedText": "另一条不同的正文内容，不应该匹配",
            },
        )
        self.assertEqual(body["errorCode"], "CONTENT_CHANGED")
        self.assertFalse(driver.delete_calls)

    def test_delete_without_publish_rejected(self):
        driver = StubGeometryDriver()
        harness = self.make_http_harness(driver=driver)
        prepared, _ = harness.prepare_ok()
        _, body = harness.http_json(
            "POST",
            "/moments/delete",
            {
                "taskId": prepared["taskId"],
                "attemptId": prepared["attemptId"],
                "contentHash": prepared["contentHash"],
                "accountId": prepared["accountId"],
                "expectedText": prepared["text"],
            },
        )
        self.assertEqual(body["errorCode"], "BAD_REQUEST")
        self.assertFalse(driver.delete_calls)

    def test_delete_unknown_attempt_rejected(self):
        driver = StubGeometryDriver()
        harness = self.make_http_harness(driver=driver)
        _, body = harness.http_json(
            "POST",
            "/moments/delete",
            {
                "taskId": "task_x",
                "attemptId": "att_x",
                "contentHash": "a" * 64,
                "accountId": "wxid_fake_account",
                "expectedText": "任意正文",
            },
        )
        self.assertEqual(body["errorCode"], "BAD_REQUEST")
        self.assertFalse(driver.delete_calls)
