from __future__ import annotations

import contextlib
import io
import json
import subprocess
import sys
import unittest
from pathlib import Path
from unittest import mock

from client import auto_configure
from client.tests import make_test_tmp
from client.tests.profile_fixtures import PROJECT_ROOT, make_plugin_root, make_profile


class CliTest(unittest.TestCase):
    def _fixture(self, root: Path):
        home = root / "home"
        home.mkdir()
        plugin = make_plugin_root(root)
        profile = make_profile(home, "desktop", plugin_root=plugin)
        discovery = {
            "profiles": [
                {
                    "name": "desktop",
                    "path": str(profile),
                    "patchPath": str(profile / "cordis.patch.yml"),
                }
            ],
            "wechatConnections": [],
        }
        return home, profile, discovery

    def _run_cli(self, root: Path, home: Path, discovery: dict, argv):
        output = io.StringIO()
        with contextlib.ExitStack() as stack:
            stack.enter_context(
                mock.patch.object(auto_configure, "PROJECT_ROOT", root / "project")
            )
            stack.enter_context(mock.patch.object(auto_configure, "_home_dir", return_value=home))
            stack.enter_context(
                mock.patch.object(auto_configure, "discover", return_value=discovery)
            )
            stack.enter_context(
                mock.patch.object(auto_configure, "_list_processes", return_value=[])
            )
            stack.enter_context(contextlib.redirect_stdout(output))
            code = auto_configure.main(argv)
        return code, output.getvalue()

    def test_cli_json_dry_run_is_parseable_and_writes_nothing(self):
        with make_test_tmp() as tmp:
            root = Path(tmp.name)
            home, profile, discovery = self._fixture(root)
            patch = profile / "cordis.patch.yml"
            original = patch.read_bytes()
            code, output = self._run_cli(root, home, discovery, ["--json"])
            self.assertEqual(code, 0)
            summary = json.loads(output)
            self.assertEqual(summary["profile"], "desktop")
            self.assertFalse(summary["applied"])
            self.assertIsNone(summary["backupPath"])
            self.assertIn("- id: dsh-moments-agent", summary["block"])
            self.assertEqual(patch.read_bytes(), original)
            self.assertEqual(list(profile.glob("*.bak")), [])

    def test_cli_apply_writes_and_reports_applied(self):
        with make_test_tmp() as tmp:
            root = Path(tmp.name)
            home, profile, discovery = self._fixture(root)
            patch = profile / "cordis.patch.yml"
            original = patch.read_bytes()
            code, output = self._run_cli(root, home, discovery, ["--apply", "--json"])
            self.assertEqual(code, 0)
            summary = json.loads(output)
            self.assertTrue(summary["applied"])
            self.assertTrue(summary["restartRequired"])
            self.assertTrue(summary["backupPath"])
            backups = list(profile.glob("cordis.patch.yml.*.bak"))
            self.assertEqual(len(backups), 1)
            self.assertTrue(summary["backupPath"].endswith(backups[0].name))
            self.assertTrue(Path(backups[0]).is_file())
            self.assertNotEqual(patch.read_bytes(), original)
            self.assertEqual(
                patch.read_text(encoding="utf-8").count("- id: dsh-moments-agent"), 1
            )

    def test_cli_json_error_exits_2_with_parseable_errors(self):
        with make_test_tmp() as tmp:
            root = Path(tmp.name)
            home = root / "empty-home"
            home.mkdir()
            code, output = self._run_cli(
                root, home, {"profiles": [], "wechatConnections": []}, ["--json"]
            )
            self.assertEqual(code, 2)
            summary = json.loads(output)
            self.assertTrue(summary["errors"])
            self.assertFalse(summary["applied"])

    def test_cli_human_dry_run_mentions_preview(self):
        with make_test_tmp() as tmp:
            root = Path(tmp.name)
            home, profile, discovery = self._fixture(root)
            original = (profile / "cordis.patch.yml").read_bytes()
            code, output = self._run_cli(root, home, discovery, [])
            self.assertEqual(code, 0)
            self.assertIn("预览模式", output)
            self.assertIn("--apply", output)
            self.assertEqual((profile / "cordis.patch.yml").read_bytes(), original)

    def test_cli_profile_argument_missing_profile_exits_2(self):
        with make_test_tmp() as tmp:
            root = Path(tmp.name)
            home, _profile, discovery = self._fixture(root)
            code, output = self._run_cli(
                root, home, discovery, ["--profile", "nope", "--json"]
            )
            self.assertEqual(code, 2)
            summary = json.loads(output)
            self.assertTrue(any("不存在" in item for item in summary["errors"]))

    def test_module_and_script_help_exit_zero(self):
        script = PROJECT_ROOT / "client" / "auto_configure.py"
        commands = [
            [sys.executable, "-X", "utf8", "-m", "client.auto_configure", "--help"],
            [sys.executable, "-X", "utf8", str(script), "--help"],
        ]
        for command in commands:
            completed = subprocess.run(
                command,
                cwd=PROJECT_ROOT,
                capture_output=True,
                text=True,
                encoding="utf-8",
                errors="replace",
                timeout=120,
            )
            self.assertEqual(completed.returncode, 0, msg=completed.stderr)
            self.assertIn("自动配置", completed.stdout)


if __name__ == "__main__":
    unittest.main()
