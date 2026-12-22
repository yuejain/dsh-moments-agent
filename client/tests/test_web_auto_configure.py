from __future__ import annotations

import json
from pathlib import Path
from unittest.mock import patch

from client import server as client_server
from client.tests.web_harness import (
    AUTO_CONFIGURE_BACKUP,
    TOKEN,
    WebServerTestBase,
    auto_configure_plan,
    fake_auto_configure_module,
    http_json,
    http_raw_json,
)
from client.webhost import first_run, settings, setup_routes


class AutoConfigureRoutesTests(WebServerTestBase):
    def test_auto_configure_get_returns_readonly_preview(self):
        module = fake_auto_configure_module()
        with patch.object(first_run, "load_auto_configure", return_value=module):
            status, _headers, raw = http_json(self.base + "/api/client/auto-configure")
        self.assertEqual(status, 200)
        text = raw.decode()
        payload = json.loads(text)["data"]
        self.assertEqual(payload["profile"], "desktop")
        self.assertEqual(payload["changedFields"], ["publishMode", "dataDir"])
        self.assertTrue(payload["detected"]["readerBaseUrl"].startswith("http://127.0.0.1:"))
        self.assertIn("warnings", payload)
        self.assertNotIn(TOKEN, text)
        self.assertNotIn("applied", payload)
        module.build_plan.assert_called_once_with(client_server.PROJECT_ROOT)
        module.apply_plan.assert_not_called()

    def test_auto_configure_get_rejects_cross_site(self):
        module = fake_auto_configure_module()
        with patch.object(first_run, "load_auto_configure", return_value=module):
            status, _headers, _raw = http_json(
                self.base + "/api/client/auto-configure",
                headers={"Origin": "https://outside.example"},
            )
        self.assertEqual(status, 403)
        module.build_plan.assert_not_called()
        module.apply_plan.assert_not_called()

    def test_auto_configure_post_requires_client_header(self):
        module = fake_auto_configure_module()
        with patch.object(first_run, "load_auto_configure", return_value=module):
            status, _headers, raw = http_json(self.base + "/api/client/auto-configure", method="POST", body={})
        self.assertEqual(status, 403)
        self.assertIn("本机客户端标记", raw.decode())
        module.build_plan.assert_not_called()
        module.apply_plan.assert_not_called()

    def test_auto_configure_preview_does_not_write(self):
        module = fake_auto_configure_module()
        headers = {"X-Requested-With": "DSHMomentsClient"}
        with patch.object(first_run, "load_auto_configure", return_value=module):
            status, _headers, raw = http_json(
                self.base + "/api/client/auto-configure",
                method="POST",
                body={"apply": False, "profile": "work"},
                headers=headers,
            )
        self.assertEqual(status, 200)
        payload = json.loads(raw)["data"]
        self.assertNotIn("applied", payload)
        module.build_plan.assert_called_once_with(client_server.PROJECT_ROOT, profile="work")
        module.apply_plan.assert_not_called()

    def test_auto_configure_apply_returns_backup_path_and_releases_lock(self):
        module = fake_auto_configure_module()
        headers = {"X-Requested-With": "DSHMomentsClient"}
        with patch.object(first_run, "load_auto_configure", return_value=module):
            status, _headers, raw = http_json(
                self.base + "/api/client/auto-configure",
                method="POST",
                body={"apply": True},
                headers=headers,
            )
        self.assertEqual(status, 200)
        text = raw.decode()
        payload = json.loads(text)["data"]
        self.assertTrue(payload["applied"])
        self.assertEqual(payload["backupPath"], AUTO_CONFIGURE_BACKUP)
        self.assertNotIn(TOKEN, text)
        module.apply_plan.assert_called_once_with(module.build_plan.return_value)
        self.assertFalse(setup_routes._auto_configure_apply_lock.locked())

    def test_auto_configure_apply_does_not_leak_unmasked_backup_path(self):
        masked = "~/.dsh/profiles/desktop/cordis.patch.yml.20261025-181000.bak"
        raw_home = "D:/secret-home/.dsh/profiles/desktop/cordis.patch.yml.20261025-181000.bak"
        applied = auto_configure_plan(backup_path=raw_home)
        module = fake_auto_configure_module(applied_plan=applied, applied_summary_backup=masked)
        headers = {"X-Requested-With": "DSHMomentsClient"}
        with patch.object(first_run, "load_auto_configure", return_value=module):
            status, _headers, raw = http_json(
                self.base + "/api/client/auto-configure",
                method="POST",
                body={"apply": True},
                headers=headers,
            )
        self.assertEqual(status, 200)
        text = raw.decode()
        self.assertIn(masked, text)
        self.assertNotIn("D:/secret-home", text)

    def test_auto_configure_apply_refuses_plan_with_errors(self):
        plan = auto_configure_plan(errors=["profile 结构不是顶层数组，拒绝写入"])
        module = fake_auto_configure_module(plan=plan)
        headers = {"X-Requested-With": "DSHMomentsClient"}
        with patch.object(first_run, "load_auto_configure", return_value=module):
            status, _headers, raw = http_json(
                self.base + "/api/client/auto-configure",
                method="POST",
                body={"apply": True},
                headers=headers,
            )
        self.assertEqual(status, 400)
        self.assertIn("拒绝写入", raw.decode())
        module.apply_plan.assert_not_called()
        self.assertFalse(setup_routes._auto_configure_apply_lock.locked())

    def test_auto_configure_post_rejects_invalid_body(self):
        module = fake_auto_configure_module()
        headers = {"X-Requested-With": "DSHMomentsClient"}
        invalid_payloads = [
            {"apply": False, "token": "should-not-be-accepted"},
            {"apply": "true"},
            {"profile": 42},
            [1, 2, 3],
        ]
        with patch.object(first_run, "load_auto_configure", return_value=module):
            for payload in invalid_payloads:
                with self.subTest(payload=payload):
                    status, _headers, _raw = http_json(
                        self.base + "/api/client/auto-configure",
                        method="POST",
                        body=payload,
                        headers=headers,
                    )
                    self.assertEqual(status, 400)
            status, raw = http_raw_json(self.base + "/api/client/auto-configure", b"{not-json")
            self.assertEqual(status, 400)
            self.assertIn("JSON", raw.decode())
        module.apply_plan.assert_not_called()

    def test_auto_configure_preview_reports_plan_errors_as_400(self):
        plan = auto_configure_plan(errors=["DSH profile 不存在：missing"])
        module = fake_auto_configure_module(plan=plan)
        headers = {"X-Requested-With": "DSHMomentsClient"}
        with patch.object(first_run, "load_auto_configure", return_value=module):
            get_status, _headers, get_raw = http_json(self.base + "/api/client/auto-configure")
            post_status, _headers, post_raw = http_json(
                self.base + "/api/client/auto-configure",
                method="POST",
                body={"apply": False, "profile": "missing"},
                headers=headers,
            )
        self.assertEqual(get_status, 400)
        self.assertEqual(post_status, 400)
        for raw in (get_raw, post_raw):
            payload = json.loads(raw)
            self.assertFalse(payload["ok"])
            self.assertIn("DSH profile 不存在", payload["message"])
        module.apply_plan.assert_not_called()

    def test_auto_configure_module_missing_returns_503(self):
        unavailable = client_server.AutoConfigureUnavailable("自动配置模块未就绪")
        headers = {"X-Requested-With": "DSHMomentsClient"}
        with patch.object(first_run, "load_auto_configure", side_effect=unavailable):
            get_status, _headers, get_raw = http_json(self.base + "/api/client/auto-configure")
            post_status, _headers, post_raw = http_json(
                self.base + "/api/client/auto-configure",
                method="POST",
                body={"apply": True},
                headers=headers,
            )
        self.assertEqual(get_status, 503)
        self.assertEqual(post_status, 503)
        for raw in (get_raw, post_raw):
            payload = json.loads(raw)
            self.assertFalse(payload["ok"])
            self.assertEqual(payload["errorCode"], "AUTO_CONFIGURE_UNAVAILABLE")
            self.assertIn("未就绪", payload["message"])

    def test_auto_configure_precondition_errors_map_to_400(self):
        build_error = ValueError("未找到任何 DSH profile，请先启动 DSH 或用 --profile 指定")
        module = fake_auto_configure_module(build_error=build_error)
        with patch.object(first_run, "load_auto_configure", return_value=module):
            status, _headers, raw = http_json(self.base + "/api/client/auto-configure")
        self.assertEqual(status, 400)
        self.assertIn("未找到任何 DSH profile", raw.decode())

        apply_error = ValueError("无法识别 dsh-moments-agent 条目边界，请手工编辑 cordis.patch.yml")
        module = fake_auto_configure_module(apply_error=apply_error)
        headers = {"X-Requested-With": "DSHMomentsClient"}
        with patch.object(first_run, "load_auto_configure", return_value=module):
            status, _headers, raw = http_json(
                self.base + "/api/client/auto-configure",
                method="POST",
                body={"apply": True},
                headers=headers,
            )
        self.assertEqual(status, 400)
        self.assertIn("条目边界", raw.decode())
        self.assertFalse(setup_routes._auto_configure_apply_lock.locked())


    # -- 首次启动自动配置引导（client/auto_configure.py 整体替换，绝不触真实文件/网络） -----

    def test_auto_configure_apply_writes_client_config_and_updates_state(self):
        data_dir = str(self.case_dir / "plugin-data")
        plan = auto_configure_plan()
        plan.detected = {**plan.detected, "dataDir": data_dir}
        applied = auto_configure_plan(backup_path=AUTO_CONFIGURE_BACKUP)
        applied.detected = {**applied.detected, "dataDir": data_dir}
        module = fake_auto_configure_module(plan=plan, applied_plan=applied)
        headers = {"X-Requested-With": "DSHMomentsClient"}
        with patch.object(first_run, "load_auto_configure", return_value=module):
            status, _headers, raw = http_json(
                self.base + "/api/client/auto-configure", method="POST",
                body={"apply": True}, headers=headers,
            )
        self.assertEqual(status, 200)
        text = raw.decode()
        self.assertNotIn(TOKEN, text)
        data = json.loads(text)["data"]
        self.assertTrue(data["applied"])
        client_config = data["clientConfig"]
        expected_token = str(Path(data_dir) / "admin-token.txt")
        self.assertTrue(client_config["updated"])
        self.assertEqual(client_config["baseUrl"], self.state.admin_url)
        self.assertEqual(client_config["tokenFile"], expected_token)
        self.assertEqual(client_config["dataDir"], data_dir)

        saved_text = settings.CONFIG_PATH.read_text(encoding="utf-8")
        self.assertNotIn(TOKEN, saved_text)
        saved = json.loads(saved_text)
        self.assertEqual(saved["baseUrl"], self.state.admin_url)
        self.assertEqual(saved["tokenFile"], expected_token)
        self.assertEqual(saved["dataDir"], data_dir)
        # ClientState 立即指向真实路径上的令牌，代理无需重启即可读新令牌。
        self.assertEqual(self.state.token_file, Path(expected_token))
        self.assertEqual(self.state.data_dir, Path(data_dir))

    def test_auto_configure_apply_client_config_failure_is_warning_only(self):
        module = fake_auto_configure_module()
        headers = {"X-Requested-With": "DSHMomentsClient"}
        with patch.object(first_run, "load_auto_configure", return_value=module), \
             patch.object(settings, "save_settings", side_effect=OSError("disk full")):
            status, _headers, raw = http_json(
                self.base + "/api/client/auto-configure", method="POST",
                body={"apply": True}, headers=headers,
            )
        self.assertEqual(status, 200)
        data = json.loads(raw.decode())["data"]
        self.assertTrue(data["applied"])
        self.assertFalse(data["clientConfig"]["updated"])
        self.assertIsNone(data["clientConfig"]["tokenFile"])
        self.assertTrue(any("客户端连接配置写入失败" in str(item) for item in data["warnings"]))
        module.apply_plan.assert_called_once()
        # 插件配置成功不受影响；ClientState 保持原连接，不指向未写入的路径。
        self.assertEqual(self.state.token_file, self._state_backup[1])
        self.assertEqual(self.state.data_dir, self._state_backup[2])

    def test_auto_configure_apply_without_detected_data_dir_only_warns(self):
        plan = auto_configure_plan()
        plan.detected = {key: value for key, value in plan.detected.items() if key != "dataDir"}
        applied = auto_configure_plan(backup_path=AUTO_CONFIGURE_BACKUP)
        applied.detected = {key: value for key, value in applied.detected.items() if key != "dataDir"}
        module = fake_auto_configure_module(plan=plan, applied_plan=applied)
        headers = {"X-Requested-With": "DSHMomentsClient"}
        with patch.object(first_run, "load_auto_configure", return_value=module):
            status, _headers, raw = http_json(
                self.base + "/api/client/auto-configure", method="POST",
                body={"apply": True}, headers=headers,
            )
        self.assertEqual(status, 200)
        data = json.loads(raw.decode())["data"]
        self.assertTrue(data["applied"])
        self.assertFalse(data["clientConfig"]["updated"])
        self.assertTrue(any("未从检测结果确定插件数据目录" in str(item) for item in data["warnings"]))
        self.assertFalse(settings.CONFIG_PATH.is_file())
