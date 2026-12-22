from __future__ import annotations

import json
import unittest
from pathlib import Path

from client.auto_configure import public_summary
from client.tests import make_test_tmp
from client.tests.profile_fixtures import (
    ACCOUNT_DIR,
    HOOK_TOKEN,
    OLD_ACCOUNT,
    OTHER_ENTRY,
    OWN_WXID,
    READER_TOKEN,
    agent_processes,
    fwd,
    make_plugin_root,
    make_profile,
    make_wechat_agent,
    reader_reply,
    run_build,
)


class DetectionTest(unittest.TestCase):
    def test_wechat_agent_detection_reader_probe_and_masking(self):
        with make_test_tmp() as tmp:
            root = Path(tmp.name)
            home = root / "home"
            home.mkdir()
            plugin = make_plugin_root(root)
            make_profile(home, "desktop", plugin_root=plugin)
            exe, data = make_wechat_agent(
                root, ports={"weflow": 11231, "onebot": 30001, "adapter": 5030, "dshPlugin": 18766}
            )
            calls: list = []
            plan = run_build(
                root, home, processes=agent_processes(exe), fetch=reader_reply(calls=calls)
            )
            self.assertEqual(plan.errors, [])
            self.assertTrue(plan.detected["wechatAgent"]["enabled"])
            self.assertEqual(plan.detected["wechatAgent"]["readerStatus"], "ok")
            self.assertEqual(
                plan.detected["wechatAgent"]["readerBaseUrl"], "http://127.0.0.1:5031"
            )
            self.assertEqual(plan.detected["wechatAgent"]["hookBaseUrl"], "http://127.0.0.1:30001")
            self.assertEqual(
                plan.detected["wechatAgent"]["ports"],
                {"weflow": 11231, "onebot": 30001, "adapter": 5030, "dshPlugin": 18766},
            )
            self.assertTrue(
                plan.detected["wechatAgent"]["hookTokenFile"].endswith(
                    "state/hook/native-token.txt"
                )
            )
            self.assertEqual(plan.detected["wechatAgent"]["account"], "wxid_a***")
            self.assertEqual(plan.detected["wechatAgent"]["ownerWxid"], "wxid_o***")
            # 配置块里写入真实账号（插件需要），但绝不写令牌正文。
            self.assertIn(f"      account: {ACCOUNT_DIR}", plan.block)
            self.assertIn(f"      ownerWxid: {OWN_WXID}", plan.block)
            self.assertIn(fwd(data / "workspace/state/wechat-io-config.json"), plan.block)
            self.assertNotIn(READER_TOKEN, plan.block)
            self.assertNotIn(HOOK_TOKEN, plan.block)
            self.assertNotIn(READER_TOKEN, json.dumps(plan.detected, ensure_ascii=False))
            # Reader 探测：回环路径、Bearer 令牌、timeout <= 3s。
            self.assertEqual(len(calls), 1)
            self.assertEqual(calls[0]["url"], "http://127.0.0.1:5031/api/v1/reader/status")
            self.assertEqual(calls[0]["headers"]["Authorization"], f"Bearer {READER_TOKEN}")
            self.assertGreater(calls[0]["timeout"], 0)
            self.assertLessEqual(calls[0]["timeout"], 3.0)

    def test_reader_status_payload_with_data_wrapper_is_supported(self):
        with make_test_tmp() as tmp:
            root = Path(tmp.name)
            home = root / "home"
            home.mkdir()
            make_profile(home, "desktop", plugin_root=make_plugin_root(root))
            exe, _data = make_wechat_agent(root)
            payload = {"ok": True, "data": {"ownWxid": OWN_WXID, "accountDirectory": ACCOUNT_DIR}}
            plan = run_build(root, home, processes=agent_processes(exe), fetch=reader_reply(payload))
            self.assertEqual(plan.detected["wechatAgent"]["account"], "wxid_a***")
            self.assertEqual(plan.detected["wechatAgent"]["ownerWxid"], "wxid_o***")
            self.assertTrue(plan.detected["wechatAgent"]["enabled"])

    def test_reader_probe_failure_degrades_without_leaking_token(self):
        with make_test_tmp() as tmp:
            root = Path(tmp.name)
            home = root / "home"
            home.mkdir()
            make_profile(home, "desktop", plugin_root=make_plugin_root(root))
            exe, _data = make_wechat_agent(root)
            plan = run_build(
                root,
                home,
                processes=agent_processes(exe),
                fetch=reader_reply(exc=RuntimeError(READER_TOKEN)),
            )
            self.assertEqual(plan.errors, [])
            self.assertTrue(plan.detected["wechatAgent"]["enabled"])
            self.assertEqual(plan.detected["wechatAgent"]["readerStatus"], "unavailable")
            self.assertEqual(plan.detected["wechatAgent"]["account"], "")
            self.assertTrue(any("Reader 状态探测失败" in item for item in plan.warnings))
            dump = json.dumps(public_summary(plan), ensure_ascii=False)
            self.assertNotIn(READER_TOKEN, dump)
            self.assertNotIn(READER_TOKEN, " ".join(plan.warnings))

    def test_non_loopback_reader_url_is_rejected(self):
        with make_test_tmp() as tmp:
            root = Path(tmp.name)
            home = root / "home"
            home.mkdir()
            make_profile(home, "desktop", plugin_root=make_plugin_root(root))
            exe, _data = make_wechat_agent(root, reader_url="http://192.168.1.50:5031")

            def must_not_be_called(*_args, **_kwargs):
                raise AssertionError("非回环 Reader 地址不应发起探测")

            plan = run_build(
                root, home, processes=agent_processes(exe), fetch=must_not_be_called
            )
            self.assertEqual(plan.errors, [])
            self.assertFalse(plan.detected["wechatAgent"]["enabled"])
            self.assertNotIn("readerBaseUrl", plan.block)
            self.assertIn("      enabled: false", plan.block)
            self.assertTrue(
                any("回环" in item for item in plan.warnings),
                msg="应提示非回环地址被拒绝",
            )

    def test_no_wechat_agent_writes_conservative_config(self):
        with make_test_tmp() as tmp:
            root = Path(tmp.name)
            home = root / "home"
            home.mkdir()
            make_profile(home, "desktop", plugin_root=make_plugin_root(root))
            plan = run_build(root, home)
            self.assertEqual(plan.errors, [])
            self.assertIsNone(plan.detected["wechatAgent"])
            self.assertIn("      enabled: false", plan.block)
            self.assertIn("      hookBaseUrl: http://127.0.0.1:11230", plan.block)
            self.assertIn("      account: ''", plan.block)
            self.assertIn("      ownerWxid: ''", plan.block)
            self.assertNotIn("readerConfigPath", plan.block)
            self.assertEqual(plan.desktopAccountAction, "none")
            self.assertTrue(any("WeChatAgent" in item for item in plan.warnings))

    def test_llm_from_wechatagent_config(self):
        with make_test_tmp() as tmp:
            root = Path(tmp.name)
            home = root / "home"
            home.mkdir()
            make_profile(home, "desktop", plugin_root=make_plugin_root(root))
            exe, _data = make_wechat_agent(
                root, provider="custom-provider", model="custom-model"
            )
            plan = run_build(
                root, home, processes=agent_processes(exe), fetch=reader_reply()
            )
            self.assertEqual(plan.detected["llm"]["provider"], "custom-provider")
            self.assertEqual(plan.detected["llm"]["model"], "custom-model")
            self.assertEqual(plan.detected["llm"]["source"], "wechatagent")
            self.assertIn("      provider: custom-provider", plan.block)
            self.assertIn("      model: custom-model", plan.block)

    def test_llm_falls_back_to_profile_agent_default_model(self):
        with make_test_tmp() as tmp:
            root = Path(tmp.name)
            home = root / "home"
            home.mkdir()
            patch_text = (
                OTHER_ENTRY
                + "- id: agent-default-model\n"
                "  name: \"@deepseek-ai/dsh-agent-default-model\"\n"
                "  config:\n"
                "    provider: profile-provider\n"
                "    model: profile-model\n"
            )
            make_profile(home, "desktop", plugin_root=make_plugin_root(root), patch_text=patch_text)
            plan = run_build(root, home)
            self.assertEqual(plan.detected["llm"]["provider"], "profile-provider")
            self.assertEqual(plan.detected["llm"]["model"], "profile-model")
            self.assertEqual(plan.detected["llm"]["source"], "profile-agent-default-model")
            self.assertIn("      provider: profile-provider", plan.block)

    def test_llm_defaults_when_nothing_detected(self):
        with make_test_tmp() as tmp:
            root = Path(tmp.name)
            home = root / "home"
            home.mkdir()
            make_profile(home, "desktop", plugin_root=make_plugin_root(root))
            plan = run_build(root, home)
            self.assertEqual(plan.detected["llm"]["provider"], "deepseek-account")
            self.assertEqual(plan.detected["llm"]["model"], "deepseek-flash")
            self.assertEqual(plan.detected["llm"]["source"], "default")
            self.assertTrue(any("默认值" in item for item in plan.warnings))

    def test_hook_base_url_falls_back_when_missing(self):
        with make_test_tmp() as tmp:
            root = Path(tmp.name)
            home = root / "home"
            home.mkdir()
            make_profile(home, "desktop", plugin_root=make_plugin_root(root))
            exe, _data = make_wechat_agent(root, hook_base_url=None)
            plan = run_build(root, home, processes=agent_processes(exe))
            self.assertEqual(plan.detected["wechatAgent"]["hookBaseUrl"], "http://127.0.0.1:11230")
            self.assertIn("      hookBaseUrl: http://127.0.0.1:11230", plan.block)

    def test_hook_token_file_omitted_when_not_present(self):
        with make_test_tmp() as tmp:
            root = Path(tmp.name)
            home = root / "home"
            home.mkdir()
            make_profile(home, "desktop", plugin_root=make_plugin_root(root))
            exe, _data = make_wechat_agent(root, hook_token=False)
            plan = run_build(root, home, processes=agent_processes(exe))
            self.assertIsNone(plan.detected["wechatAgent"]["hookTokenFile"])
            self.assertNotIn("hookTokenFile", plan.block)

    def test_existing_literals_drive_changed_fields_and_warnings(self):
        with make_test_tmp() as tmp:
            root = Path(tmp.name)
            home = root / "home"
            home.mkdir()
            patch_text = (
                OTHER_ENTRY
                + "- id: dsh-moments-agent\n"
                "  name: dsh-moments-agent\n"
                "  config:\n"
                "    enabled: true\n"
                "    dataDir: old-relative-data\n"
                "    publishMode: APPROVAL_REQUIRED\n"
                "    wechatAgent:\n"
                "      enabled: false\n"
                "      readerBaseUrl: http://127.0.0.1:9999\n"
                "      hookBaseUrl: http://127.0.0.1:9998\n"
                f"      account: '{OLD_ACCOUNT}'\n"
                "      ownerWxid: old-owner\n"
                "    adminServer:\n"
                "      enabled: true\n"
                "      port: 18888\n"
            )
            make_profile(
                home, "desktop", plugin_root=make_plugin_root(root), patch_text=patch_text
            )
            exe, _data = make_wechat_agent(root)
            plan = run_build(
                root, home, processes=agent_processes(exe), fetch=reader_reply()
            )
            self.assertEqual(plan.errors, [])
            self.assertTrue(plan.existed)
            self.assertTrue(
                {
                    "dataDir",
                    "publishMode",
                    "wechatAgent.enabled",
                    "wechatAgent.readerBaseUrl",
                    "wechatAgent.hookBaseUrl",
                    "wechatAgent.account",
                    "wechatAgent.ownerWxid",
                    "adminServer.port",
                }.issubset(set(plan.changedFields))
            )
            warnings = " ".join(plan.warnings)
            self.assertIn("dataDir", warnings)
            self.assertIn("18888", warnings)
            self.assertIn("APPROVAL_REQUIRED", warnings)
            # 旧账号在 warnings 里也必须掩码。
            self.assertNotIn(OLD_ACCOUNT, warnings)
            self.assertIn("wxid_o***", warnings)

    def test_missing_reader_token_skips_probe(self):
        with make_test_tmp() as tmp:
            root = Path(tmp.name)
            home = root / "home"
            home.mkdir()
            make_profile(home, "desktop", plugin_root=make_plugin_root(root))
            exe, _data = make_wechat_agent(root, token=None)

            def must_not_be_called(*_args, **_kwargs):
                raise AssertionError("没有 Reader 令牌时不应发起探测")

            plan = run_build(
                root, home, processes=agent_processes(exe), fetch=must_not_be_called
            )
            self.assertTrue(plan.detected["wechatAgent"]["enabled"])
            self.assertEqual(plan.detected["wechatAgent"]["readerStatus"], "configured")
            self.assertTrue(any("令牌" in item for item in plan.warnings))
            self.assertTrue(any("留空" in item for item in plan.warnings))
