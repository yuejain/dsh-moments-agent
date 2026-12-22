from __future__ import annotations

import codecs
import json
import os
import unittest
from pathlib import Path
from unittest import mock

from client.auto_configure import AutoConfigError, apply_plan, merge_patch_text, public_summary
from client.tests import make_test_tmp
from client.tests.profile_fixtures import (
    ACCOUNT_DIR,
    HOOK_TOKEN,
    LATER,
    NOW,
    OTHER_ENTRY,
    OWN_WXID,
    READER_TOKEN,
    agent_processes,
    make_plugin_root,
    make_profile,
    make_wechat_agent,
    reader_reply,
    run_build,
)


class ApplyTest(unittest.TestCase):
    def _fixture(self, root: Path):
        home = root / "home"
        home.mkdir()
        plugin = make_plugin_root(root)
        profile = make_profile(home, "desktop", plugin_root=plugin)
        exe, _data = make_wechat_agent(root)
        return home, plugin, profile, agent_processes(exe)

    def test_apply_writes_block_backup_and_desktop_account(self):
        with make_test_tmp() as tmp:
            root = Path(tmp.name)
            home, _plugin, profile, processes = self._fixture(root)
            patch = profile / "cordis.patch.yml"
            original = patch.read_bytes()
            plan = run_build(root, home, processes=processes, fetch=reader_reply())
            self.assertEqual(plan.errors, [])
            self.assertEqual(plan.desktopAccountAction, "create")
            applied = apply_plan(plan)
            self.assertIs(applied, plan)
            self.assertTrue(plan.applied)
            current = patch.read_text(encoding="utf-8")
            expected = merge_patch_text(original.decode("utf-8"), plan.block)
            self.assertEqual(current, expected)
            self.assertEqual(current.count("- id: dsh-moments-agent"), 1)
            # 其他条目与注释保持原样。
            self.assertIn("- id: other", current)
            self.assertIn("# 其他插件注释", current)
            self.assertEqual(current.count("- id: other"), 1)
            backup = Path(plan.backupPath)
            self.assertTrue(backup.is_file())
            self.assertEqual(backup.name, "cordis.patch.yml.20261025-183000.bak")
            self.assertEqual(backup.read_bytes(), original)
            account_file = Path(plan.desktopAccountPath)
            self.assertEqual(account_file.read_text(encoding="utf-8"), ACCOUNT_DIR + "\n")
            self.assertEqual(plan.desktopAccountAction, "created")
            self.assertTrue(any("重启 DSH" in item for item in plan.warnings))
            self.assertEqual(list(profile.glob("*.tmp-*")), [])
            self.assertFalse(list(profile.glob("*.tmp")))

    def test_build_alone_never_writes(self):
        with make_test_tmp() as tmp:
            root = Path(tmp.name)
            home, _plugin, profile, processes = self._fixture(root)
            patch = profile / "cordis.patch.yml"
            original = patch.read_bytes()
            plan = run_build(root, home, processes=processes, fetch=reader_reply())
            self.assertEqual(plan.errors, [])
            self.assertFalse(plan.applied)
            self.assertIsNone(plan.backupPath)
            self.assertEqual(patch.read_bytes(), original)
            self.assertEqual(list(profile.glob("*.bak")), [])
            self.assertFalse(Path(plan.desktopAccountPath).exists())

    def test_second_apply_is_idempotent_and_backs_up_again(self):
        with make_test_tmp() as tmp:
            root = Path(tmp.name)
            home, _plugin, profile, processes = self._fixture(root)
            patch = profile / "cordis.patch.yml"
            first = run_build(root, home, processes=processes, fetch=reader_reply(), now=NOW)
            apply_plan(first)
            content_after_first = patch.read_bytes()
            second = run_build(
                root, home, processes=processes, fetch=reader_reply(), now=LATER
            )
            self.assertEqual(second.errors, [])
            self.assertEqual(second.changedFields, [])
            apply_plan(second)
            self.assertEqual(patch.read_bytes(), content_after_first)
            self.assertEqual(
                patch.read_text(encoding="utf-8").count("- id: dsh-moments-agent"), 1
            )
            backups = sorted(profile.glob("cordis.patch.yml.*.bak"))
            self.assertEqual(len(backups), 2)
            self.assertEqual(
                sorted(item.name for item in backups),
                [
                    "cordis.patch.yml.20261025-183000.bak",
                    "cordis.patch.yml.20261025-193000.bak",
                ],
            )

    def test_same_timestamp_backups_do_not_overwrite(self):
        with make_test_tmp() as tmp:
            root = Path(tmp.name)
            home, _plugin, profile, processes = self._fixture(root)
            first = run_build(root, home, processes=processes, fetch=reader_reply(), now=NOW)
            apply_plan(first)
            second = run_build(root, home, processes=processes, fetch=reader_reply(), now=NOW)
            apply_plan(second)
            names = sorted(item.name for item in profile.glob("cordis.patch.yml.*.bak"))
            self.assertEqual(len(names), 2)
            self.assertIn("cordis.patch.yml.20261025-183000.bak", names)
            self.assertIn("cordis.patch.yml.20261025-183000-1.bak", names)

    def test_apply_refuses_plan_with_errors(self):
        with make_test_tmp() as tmp:
            root = Path(tmp.name)
            home = root / "home"
            home.mkdir()
            make_profile(home, "desktop", register=False)
            plan = run_build(root, home, profile="missing")
            self.assertTrue(plan.errors)
            with self.assertRaises(AutoConfigError):
                apply_plan(plan)

    def test_atomic_write_failure_keeps_original_intact(self):
        with make_test_tmp() as tmp:
            root = Path(tmp.name)
            home, _plugin, profile, processes = self._fixture(root)
            patch = profile / "cordis.patch.yml"
            original = patch.read_bytes()
            plan = run_build(root, home, processes=processes, fetch=reader_reply())
            with mock.patch.object(os, "replace", side_effect=OSError("disk full")):
                with self.assertRaises(AutoConfigError):
                    apply_plan(plan)
            self.assertEqual(patch.read_bytes(), original)
            self.assertEqual(list(profile.glob("*.tmp-*")), [])
            self.assertFalse(plan.applied)

    def test_apply_preserves_bom(self):
        with make_test_tmp() as tmp:
            root = Path(tmp.name)
            home, _plugin, profile, processes = self._fixture(root)
            patch = profile / "cordis.patch.yml"
            text = "# bom profile\n" + OTHER_ENTRY
            patch.write_bytes(codecs.BOM_UTF8 + text.encode("utf-8"))
            plan = run_build(root, home, processes=processes, fetch=reader_reply())
            self.assertEqual(plan.errors, [])
            apply_plan(plan)
            data = patch.read_bytes()
            self.assertTrue(data.startswith(codecs.BOM_UTF8))
            self.assertIn("- id: dsh-moments-agent", data.decode("utf-8-sig"))

    def test_desktop_account_unchanged_when_content_matches(self):
        with make_test_tmp() as tmp:
            root = Path(tmp.name)
            home, _plugin, profile, processes = self._fixture(root)
            probe = run_build(root, home, processes=processes, fetch=reader_reply())
            account_file = Path(probe.desktopAccountPath)
            account_file.parent.mkdir(parents=True, exist_ok=True)
            account_file.write_text(ACCOUNT_DIR + "\n", encoding="utf-8")
            plan = run_build(root, home, processes=processes, fetch=reader_reply())
            self.assertEqual(plan.desktopAccountAction, "unchanged")
            apply_plan(plan)
            self.assertEqual(account_file.read_text(encoding="utf-8"), ACCOUNT_DIR + "\n")
            self.assertEqual(plan.desktopAccountAction, "unchanged")

    def test_desktop_account_different_content_is_kept(self):
        with make_test_tmp() as tmp:
            root = Path(tmp.name)
            home, _plugin, profile, processes = self._fixture(root)
            probe = run_build(root, home, processes=processes, fetch=reader_reply())
            account_file = Path(probe.desktopAccountPath)
            account_file.parent.mkdir(parents=True, exist_ok=True)
            account_file.write_text("other-account\n", encoding="utf-8")
            plan = run_build(root, home, processes=processes, fetch=reader_reply())
            self.assertEqual(plan.desktopAccountAction, "keep")
            self.assertTrue(any("不覆盖" in item for item in plan.warnings))
            apply_plan(plan)
            self.assertEqual(account_file.read_text(encoding="utf-8"), "other-account\n")
            self.assertEqual(plan.desktopAccountAction, "keep")
            self.assertTrue(any("保留" in item for item in plan.warnings))

    def test_desktop_account_skipped_without_reader(self):
        with make_test_tmp() as tmp:
            root = Path(tmp.name)
            home = root / "home"
            home.mkdir()
            make_profile(home, "desktop", plugin_root=make_plugin_root(root))
            plan = run_build(root, home)
            self.assertEqual(plan.desktopAccountAction, "none")
            apply_plan(plan)
            self.assertEqual(plan.desktopAccountAction, "none")
            self.assertFalse(Path(plan.desktopAccountPath).exists())


class SummaryTest(unittest.TestCase):
    def _summary(self, root: Path):
        home = root / "home"
        home.mkdir()
        plugin = make_plugin_root(home / "tools")
        make_profile(home, "desktop", plugin_root=plugin)
        exe, _data = make_wechat_agent(root)
        plan = run_build(root, home, processes=agent_processes(exe), fetch=reader_reply())
        self.assertEqual(plan.errors, [])
        return plan, public_summary(plan)

    def test_public_summary_redacts_home_wxid_and_tokens(self):
        with make_test_tmp() as tmp:
            root = Path(tmp.name)
            plan, summary = self._summary(root)
            raw = json.dumps(summary, ensure_ascii=False)
            home = Path(plan.userHome)
            self.assertNotIn(str(home), raw)
            self.assertNotIn(str(home).replace("\\", "/"), raw)
            self.assertNotIn(OWN_WXID, raw)
            self.assertNotIn(ACCOUNT_DIR, raw)
            self.assertNotIn(READER_TOKEN, raw)
            self.assertNotIn(HOOK_TOKEN, raw)
            self.assertTrue(str(summary["dataDir"]).startswith("~"))
            self.assertIn("~/", summary["dataDir"])
            self.assertEqual(summary["detected"]["wechatAgent"]["account"], "wxid_a***")
            self.assertEqual(summary["detected"]["wechatAgent"]["ownerWxid"], "wxid_o***")
            # 默认 ensure_ascii 也必须可序列化（JSON 安全）。
            json.dumps(summary)
            for key in (
                "profile",
                "patchPath",
                "existed",
                "block",
                "changedFields",
                "detected",
                "warnings",
                "errors",
                "backupPath",
                "dataDir",
                "desktopAccountPath",
                "desktopAccountAction",
                "applied",
                "restartRequired",
            ):
                self.assertIn(key, summary)

    def test_changed_fields_are_only_field_names(self):
        with make_test_tmp() as tmp:
            root = Path(tmp.name)
            _plan, summary = self._summary(root)
            self.assertTrue(summary["changedFields"])
            for name in summary["changedFields"]:
                self.assertIsInstance(name, str)
                self.assertNotIn("wxid", name)
                self.assertNotIn("/", name)

    def test_summary_after_apply_reports_backup_and_restart(self):
        with make_test_tmp() as tmp:
            root = Path(tmp.name)
            home = root / "home"
            home.mkdir()
            plugin = make_plugin_root(root)
            make_profile(home, "desktop", plugin_root=plugin)
            exe, _data = make_wechat_agent(root)
            plan = run_build(
                root, home, processes=agent_processes(exe), fetch=reader_reply()
            )
            apply_plan(plan)
            summary = public_summary(plan)
            self.assertTrue(summary["applied"])
            self.assertTrue(summary["restartRequired"])
            self.assertTrue(summary["backupPath"])
            self.assertNotIn(str(home), json.dumps(summary, ensure_ascii=False))
