from __future__ import annotations

import json
import unittest
from pathlib import Path

from client import auto_configure
from client.auto_configure import (
    AutoConfigError,
    merge_patch_text,
    read_entry_literals,
    render_block,
)
from client.tests import make_test_tmp
from client.tests.profile_fixtures import (
    OTHER_ENTRY,
    fwd,
    make_plugin_root,
    make_profile,
    run_build,
)


class ProfileSelectionTest(unittest.TestCase):
    def test_selects_registered_profile_and_derives_plugin_root_from_link(self):
        with make_test_tmp() as tmp:
            root = Path(tmp.name)
            home = root / "home"
            home.mkdir()
            plugin = make_plugin_root(root)
            profile = make_profile(home, "desktop", plugin_root=plugin)
            plan = run_build(root, home)
            self.assertEqual(plan.errors, [])
            self.assertEqual(plan.profile, "desktop")
            self.assertEqual(Path(plan.patchPath), (profile / "cordis.patch.yml").resolve())
            self.assertEqual(plan.dataDir, fwd(plugin / "data"))
            self.assertEqual(plan.detected["dataDirSource"], "profile-package.json-link")
            self.assertFalse(plan.existed)
            self.assertIn("- id: dsh-moments-agent", plan.block)
            self.assertEqual(plan.detected["availableProfiles"], ["desktop"])

    def test_selects_registered_profile_via_bundle_only(self):
        with make_test_tmp() as tmp:
            root = Path(tmp.name)
            home = root / "home"
            home.mkdir()
            plugin = make_plugin_root(root)
            registered = make_profile(home, "alpha", plugin_root=plugin, register=False)
            # 只用 bundles 注册（没有 dependencies 记录）
            (registered / "package.json").write_text(
                json.dumps(
                    {
                        "name": "dsh-profile-alpha",
                        "dsh": {"profile": {"bundles": ["dsh-moments-agent"]}},
                    }
                ),
                encoding="utf-8",
            )
            make_profile(home, "desktop", register=False)
            plan = run_build(root, home)
            self.assertEqual(plan.errors, [])
            self.assertEqual(plan.profile, "alpha")

    def test_multiple_registered_profiles_require_explicit_profile(self):
        with make_test_tmp() as tmp:
            root = Path(tmp.name)
            home = root / "home"
            home.mkdir()
            plugin = make_plugin_root(root)
            make_profile(home, "one", plugin_root=plugin)
            make_profile(home, "two", plugin_root=plugin)
            plan = run_build(root, home)
            self.assertEqual(plan.profile, "")
            self.assertTrue(any("--profile" in item for item in plan.errors))
            self.assertEqual(plan.block, "")

    def test_defaults_to_desktop_when_no_registered_profile(self):
        with make_test_tmp() as tmp:
            root = Path(tmp.name)
            home = root / "home"
            home.mkdir()
            make_profile(home, "alpha", register=False)
            desktop = make_profile(home, "desktop", register=False)
            plan = run_build(root, home)
            self.assertEqual(plan.errors, [])
            self.assertEqual(plan.profile, "desktop")
            self.assertEqual(Path(plan.patchPath), desktop / "cordis.patch.yml")
            self.assertTrue(any("desktop" in item for item in plan.warnings))

    def test_named_profile_that_does_not_exist_reports_error(self):
        with make_test_tmp() as tmp:
            root = Path(tmp.name)
            home = root / "home"
            home.mkdir()
            make_profile(home, "desktop", register=False)
            plan = run_build(root, home, profile="missing")
            self.assertTrue(any("profile 不存在" in item for item in plan.errors))
            self.assertEqual(plan.block, "")

    def test_profile_without_cordis_patch_reports_error(self):
        with make_test_tmp() as tmp:
            root = Path(tmp.name)
            home = root / "home"
            home.mkdir()
            profile = make_profile(home, "desktop", register=False)
            (profile / "cordis.patch.yml").unlink()
            plan = run_build(root, home)
            self.assertTrue(any("cordis.patch.yml" in item for item in plan.errors))
            self.assertEqual(plan.block, "")

    def test_plugin_root_from_node_modules_when_no_link(self):
        with make_test_tmp() as tmp:
            root = Path(tmp.name)
            home = root / "home"
            home.mkdir()
            profile = make_profile(home, "solo", register=False)
            plugin = profile / "node_modules" / "dsh-moments-agent"
            plugin.mkdir(parents=True)
            (plugin / "package.json").write_text('{"name":"dsh-moments-agent"}', encoding="utf-8")
            plan = run_build(root, home)
            self.assertEqual(plan.errors, [])
            self.assertEqual(plan.detected["dataDirSource"], "profile-node_modules")
            self.assertEqual(plan.dataDir, fwd(plugin / "data"))

    def test_fallback_data_dir_uses_project_root_with_warning(self):
        with make_test_tmp() as tmp:
            root = Path(tmp.name)
            home = root / "home"
            home.mkdir()
            make_profile(home, "desktop", register=False)
            project = root / "project"
            project.mkdir()
            plan = run_build(root, home, project_root=project)
            self.assertEqual(plan.errors, [])
            self.assertEqual(plan.detected["dataDirSource"], "project-root-fallback")
            self.assertEqual(plan.dataDir, fwd(project / "data"))
            self.assertTrue(any("回退" in item for item in plan.warnings))


class BlockRenderingTest(unittest.TestCase):
    def test_block_contains_safe_defaults(self):
        block = render_block(
            data_dir="D:/data", llm_provider="deepseek-account", llm_model="deepseek-flash",
            wechat_agent={"enabled": False, "hookBaseUrl": auto_configure.DEFAULT_HOOK_BASE_URL},
        )
        for expected in (
            "- id: dsh-moments-agent",
            "    publishMode: PREPARE_ONLY",
            "    killSwitch: false",
            "    scheduleEnabled: false",
            "    ownerChannel: manual",
            "      provider: deepseek-account",
            "      model: deepseek-flash",
            "      enabled: false",
            "      hookBaseUrl: http://127.0.0.1:11230",
            "    desktopExecutor:\n      enabled: true",
            "      officialApiEnabled: false",
            "        - manual-subscription",
            "        - local-import",
            "      dailyLimit: 2",
            "      quietHours: ['23:00', '08:00']",
            "      port: 18766",
            "      tokenFile: data/admin-token.txt",
            "    chatMemory:",
            "      enabled: false",
            "      account: ''",
            "      ownerWxid: ''",
        ):
            self.assertIn(expected, block)
        self.assertTrue(block.endswith("\n"))
        self.assertTrue(block.startswith("- id: dsh-moments-agent"))
        self.assertIn("# 由自动配置生成", block)

    def test_block_quotes_paths_with_spaces_and_uses_forward_slashes(self):
        block = render_block(
            data_dir="D:/my plugins/仪表盘/data",
            llm_provider="deepseek-account",
            llm_model="deepseek-flash",
            wechat_agent={"enabled": True, "hookBaseUrl": "http://127.0.0.1:11230"},
        )
        self.assertIn("dataDir: 'D:/my plugins/仪表盘/data'", block)
        self.assertNotIn("\\", block)

    def test_read_entry_literals_reads_scalars_and_never_evaluates(self):
        text = (
            "- id: dsh-moments-agent\n"
            "  name: dsh-moments-agent\n"
            "  config:\n"
            "    dataDir: custom-data\n"
            "    publishMode: APPROVAL_REQUIRED\n"
            "    killSwitch: true\n"
            "    wechatAgent:\n"
            "      enabled: false\n"
            "      readerBaseUrl: \"http://127.0.0.1:5031\"\n"
            "      hookBaseUrl: http://127.0.0.1:30001\n"
            "      readerConfigPath: !!js doNotEval()\n"
            "      account: 'wxid_quoted_123456'\n"
            "      ownerWxid: wxid_plain_123456\n"
            "    adminServer:\n"
            "      port: 18888\n"
        )
        values = read_entry_literals(text)
        self.assertEqual(values["dataDir"], "custom-data")
        self.assertEqual(values["publishMode"], "APPROVAL_REQUIRED")
        self.assertIs(values["killSwitch"], True)
        self.assertIs(values["wechatAgent.enabled"], False)
        self.assertEqual(values["wechatAgent.readerBaseUrl"], "http://127.0.0.1:5031")
        self.assertEqual(values["wechatAgent.hookBaseUrl"], "http://127.0.0.1:30001")
        self.assertEqual(values["wechatAgent.account"], "wxid_quoted_123456")
        self.assertEqual(values["wechatAgent.ownerWxid"], "wxid_plain_123456")
        self.assertEqual(values["adminServer.port"], 18888)
        self.assertNotIn("wechatAgent.readerConfigPath", values)
        self.assertNotIn("doNotEval", json.dumps(values))

class MergeTest(unittest.TestCase):
    def _block(self, data_dir="D:/new-data"):
        return render_block(
            data_dir=data_dir,
            llm_provider="deepseek-account",
            llm_model="deepseek-flash",
            wechat_agent={"enabled": False, "hookBaseUrl": auto_configure.DEFAULT_HOOK_BASE_URL},
        )

    def test_replaces_existing_block_preserving_other_entries_comments_and_js(self):
        original = (
            "# header comment\n"
            "- id: other\n"
            "  name: other\n"
            "  config:\n"
            "    enabled: true\n"
            "\n"
            "# 插件条目之前的注释\n"
            "- id: dsh-moments-agent\n"
            "  name: dsh-moments-agent\n"
            "  config:\n"
            "    dataDir: OLD_DATA_DIR\n"
            "    wechatAgent:\n"
            "      enabled: true\n"
            "\n"
            "# next 条目的注释\n"
            "- id: another\n"
            "  name: another\n"
            "  config: !!js doNotEval()\n"
        )
        merged = merge_patch_text(original, self._block())
        self.assertEqual(merged.count("- id: dsh-moments-agent"), 1)
        self.assertNotIn("OLD_DATA_DIR", merged)
        self.assertIn("dataDir: D:/new-data", merged)
        for preserved in (
            "# header comment",
            "- id: other",
            "# 插件条目之前的注释",
            "# next 条目的注释",
            "- id: another",
            "config: !!js doNotEval()",
        ):
            self.assertIn(preserved, merged)
        self.assertLess(merged.index("dataDir: D:/new-data"), merged.index("# next 条目的注释"))

    def test_appends_when_entry_missing(self):
        original = "- id: other\n  config:\n    enabled: true"
        merged = merge_patch_text(original, self._block())
        self.assertTrue(merged.startswith("- id: other"))
        self.assertEqual(merged.count("- id: dsh-moments-agent"), 1)
        self.assertIn("\n\n- id: dsh-moments-agent", merged)
        self.assertTrue(merged.endswith("\n"))

    def test_appends_to_empty_file(self):
        merged = merge_patch_text("", self._block())
        self.assertTrue(merged.startswith("- id: dsh-moments-agent"))
        self.assertEqual(merged.count("- id: dsh-moments-agent"), 1)
        self.assertTrue(merged.endswith("\n"))

    def test_appends_to_comment_only_file(self):
        merged = merge_patch_text("# only a comment\n", self._block())
        self.assertTrue(merged.startswith("# only a comment"))
        self.assertIn("- id: dsh-moments-agent", merged)

    def test_rejects_non_array_structure(self):
        for text in ("foo: bar\n", "{}\n", "[1, 2]\n"):
            with self.assertRaises(AutoConfigError) as raised:
                merge_patch_text(text, self._block())
            self.assertIn("手工配置", str(raised.exception))

    def test_rejects_duplicate_plugin_entries(self):
        original = (
            "- id: dsh-moments-agent\n  config:\n    dataDir: a\n"
            "- id: other\n  config:\n    enabled: true\n"
            "- id: dsh-moments-agent\n  config:\n    dataDir: b\n"
        )
        with self.assertRaises(AutoConfigError) as raised:
            merge_patch_text(original, self._block())
        self.assertIn("条目", str(raised.exception))

    def test_merge_is_idempotent(self):
        original = "# header\n" + OTHER_ENTRY
        first = merge_patch_text(original, self._block())
        second = merge_patch_text(first, self._block())
        self.assertEqual(first, second)
        self.assertEqual(first.count("- id: dsh-moments-agent"), 1)

    def test_preserves_crlf_newlines(self):
        original = "- id: other\r\n  config:\r\n    enabled: true\r\n"
        merged = merge_patch_text(original, self._block())
        self.assertIn("- id: other\r\n", merged)
        self.assertIn("    dataDir: D:/new-data\r\n", merged)
        self.assertEqual(merged.count("\r\n"), merged.count("\n"))
