from __future__ import annotations

import json
import threading
import time
from unittest.mock import Mock, patch

from client import server as client_server
from client.tests.web_harness import (
    TOKEN,
    WebServerTestBase,
    auto_configure_plan,
    fake_auto_configure_module,
    http_json,
)
from client.webhost import first_run, settings


class FirstRunTests(WebServerTestBase):
    def test_browser_url_marks_first_run_without_changing_route(self):
        self.assertEqual(client_server.browser_url(18770, False), "http://127.0.0.1:18770/")
        self.assertEqual(client_server.browser_url(18770, True), "http://127.0.0.1:18770/?firstrun=1")

    def test_first_run_status_matrix(self):
        status = client_server.first_run_status()
        self.assertTrue(status["firstRun"])
        self.assertTrue(status["configMissing"])
        self.assertFalse(status["setupCompleted"])

        self._write_client_config_file()
        status = client_server.first_run_status()
        self.assertTrue(status["firstRun"])
        self.assertFalse(status["configMissing"])
        self.assertFalse(status["setupCompleted"])

        self._write_setup_state(False)
        self.assertTrue(client_server.first_run_status()["firstRun"])

        self._write_setup_state(True)
        status = client_server.first_run_status()
        self.assertFalse(status["firstRun"])
        self.assertFalse(status["configMissing"])
        self.assertTrue(status["setupCompleted"])

        settings.CONFIG_PATH.unlink()
        self.assertTrue(client_server.first_run_status()["configMissing"])
        self.assertFalse(client_server.first_run_status()["firstRun"])

    def test_first_run_endpoint_reports_config_missing_and_detects(self):
        module = fake_auto_configure_module()
        with patch.object(first_run, "load_auto_configure", return_value=module), \
             patch.object(first_run, "FIRST_RUN_WAIT_SECONDS", 2.0):
            status, _headers, raw = http_json(self.base + "/api/client/first-run?refresh=1")
        self.assertEqual(status, 200)
        text = raw.decode()
        self.assertNotIn(TOKEN, text)
        data = json.loads(text)["data"]
        self.assertTrue(data["firstRun"])
        self.assertTrue(data["configMissing"])
        self.assertFalse(data["setupCompleted"])
        self.assertIs(data["needsAutoConfigure"], True)
        self.assertEqual(data["autoConfigure"]["profile"], "desktop")
        self.assertIn("detected", data["autoConfigure"])
        self.assertIsNotNone(data["checkedAt"])
        module.apply_plan.assert_not_called()

    def test_first_run_endpoint_not_first_run_skips_detection(self):
        self._write_client_config_file()
        self._write_setup_state(True)
        module = fake_auto_configure_module()
        with patch.object(first_run, "load_auto_configure", return_value=module):
            status, _headers, raw = http_json(self.base + "/api/client/first-run?refresh=1")
        self.assertEqual(status, 200)
        data = json.loads(raw.decode())["data"]
        self.assertFalse(data["firstRun"])
        self.assertTrue(data["setupCompleted"])
        self.assertFalse(data["configMissing"])
        self.assertIs(data["needsAutoConfigure"], False)
        self.assertIsNone(data["autoConfigure"])
        self.assertIn("已完成", data["reason"])
        module.build_plan.assert_not_called()

    def test_first_run_pending_does_not_block_and_recovers(self):
        release = threading.Event()
        inner = fake_auto_configure_module()
        original_build = inner.build_plan
        inner.build_plan = Mock(side_effect=lambda *args, **kwargs: (release.wait(10), original_build(*args, **kwargs))[1])
        try:
            with patch.object(first_run, "load_auto_configure", return_value=inner), \
                 patch.object(first_run, "FIRST_RUN_WAIT_SECONDS", 0.1):
                started = time.monotonic()
                status, _headers, raw = http_json(self.base + "/api/client/first-run?refresh=1")
                elapsed = time.monotonic() - started
        finally:
            release.set()
        self.assertEqual(status, 200)
        data = json.loads(raw.decode())["data"]
        self.assertIsNone(data["needsAutoConfigure"])
        self.assertIsNone(data["autoConfigure"])
        self.assertEqual(data["reason"], "检测中")
        self.assertLess(elapsed, 2.0, "端点等待检测超时不应超过约 5 秒；测试中缩短为 0.1s")

        deadline = time.monotonic() + 5
        while first_run._first_run_detection.snapshot()["needsAutoConfigure"] is None and time.monotonic() < deadline:
            time.sleep(0.02)
        with patch.object(first_run, "load_auto_configure", return_value=inner), \
             patch.object(first_run, "FIRST_RUN_WAIT_SECONDS", 2.0):
            status, _headers, raw = http_json(self.base + "/api/client/first-run")
        data = json.loads(raw.decode())["data"]
        self.assertIs(data["needsAutoConfigure"], True)
        self.assertEqual(data["autoConfigure"]["profile"], "desktop")

    def test_first_run_detection_failure_degrades_to_tutorial(self):
        module = fake_auto_configure_module(build_error=RuntimeError("boom"))
        with patch.object(first_run, "load_auto_configure", return_value=module), \
             patch.object(first_run, "FIRST_RUN_WAIT_SECONDS", 2.0):
            status, _headers, raw = http_json(self.base + "/api/client/first-run?refresh=1")
        self.assertEqual(status, 200)
        data = json.loads(raw.decode())["data"]
        self.assertTrue(data["firstRun"])
        self.assertIs(data["needsAutoConfigure"], False)
        self.assertIsNone(data["autoConfigure"])
        self.assertIn("检测失败", data["reason"])
        self.assertIsNotNone(data["checkedAt"])

    def test_first_run_module_unavailable_degrades(self):
        unavailable = client_server.AutoConfigureUnavailable("自动配置模块未就绪")
        with patch.object(first_run, "load_auto_configure", side_effect=unavailable), \
             patch.object(first_run, "FIRST_RUN_WAIT_SECONDS", 2.0):
            status, _headers, raw = http_json(self.base + "/api/client/first-run?refresh=1")
        self.assertEqual(status, 200)
        data = json.loads(raw.decode())["data"]
        self.assertIs(data["needsAutoConfigure"], False)
        self.assertIsNone(data["autoConfigure"])
        self.assertIn("未就绪", data["reason"])

    def test_first_run_plan_errors_are_not_offered_for_apply(self):
        plan = auto_configure_plan(errors=["DSH profile 不存在：missing"])
        module = fake_auto_configure_module(plan=plan)
        with patch.object(first_run, "load_auto_configure", return_value=module), \
             patch.object(first_run, "FIRST_RUN_WAIT_SECONDS", 2.0):
            status, _headers, raw = http_json(self.base + "/api/client/first-run?refresh=1")
        self.assertEqual(status, 200)
        data = json.loads(raw.decode())["data"]
        self.assertIs(data["needsAutoConfigure"], False)
        self.assertEqual(data["autoConfigure"]["errors"], ["DSH profile 不存在：missing"])
        self.assertIn("DSH profile 不存在", data["reason"])

    def test_first_run_refresh_recomputes_but_cache_is_reused(self):
        module = fake_auto_configure_module()
        with patch.object(first_run, "load_auto_configure", return_value=module), \
             patch.object(first_run, "FIRST_RUN_WAIT_SECONDS", 2.0):
            http_json(self.base + "/api/client/first-run?refresh=1")
            first = module.build_plan.call_count
            http_json(self.base + "/api/client/first-run")
            cached = module.build_plan.call_count
            http_json(self.base + "/api/client/first-run?refresh=1")
            refreshed = module.build_plan.call_count
        self.assertEqual(first, 1)
        self.assertEqual(cached, 1, "10 分钟缓存内不应重复检测")
        self.assertGreater(refreshed, cached, "refresh=1 应强制重算")

    # -- apply 成功后的客户端连接配置同步（dataDir/令牌路径） --------------------
