from __future__ import annotations

import pathlib
import sys
from desktop.config import ExecutorConfig
from desktop.geometry_driver import GeometryWechatDriver
from desktop.tests.geometry_fixtures import GeometryTestBase


class GeometryConfigTest(GeometryTestBase):
    def test_cli_geometry_flags(self):
        from desktop.server import build_config, build_parser

        parser = build_parser()
        args = parser.parse_args(
            [
                "--driver",
                "geometry",
                "--geometry-allow-publish",
                "--mode",
                "APPROVAL_REQUIRED",
                "--allow-publish",
                "--ocr-python",
                sys.executable,
                "--max-publish-click-retries",
                "2",
                "--retry-backoff-seconds",
                "1.5",
                "--port",
                "0",
            ]
        )
        config = build_config(args)
        self.assertEqual(config.driver, "geometry")
        self.assertTrue(config.geometry_allow_publish)
        self.assertTrue(config.effective_geometry_publish)
        self.assertEqual(config.ocr_python, str(pathlib.Path(sys.executable)))
        self.assertEqual(config.max_publish_click_retries, 2)
        self.assertEqual(config.retry_backoff_seconds, 1.5)

    def test_geometry_publish_flag_does_not_bypass_approval_mode(self):
        config = ExecutorConfig(
            driver="geometry",
            mode="PREPARE_ONLY",
            allow_publish=True,
            geometry_allow_publish=True,
            token="t" * 32,
            log_file=None,
        )
        config.validate()
        self.assertFalse(config.effective_geometry_publish)

    def test_config_rejects_invalid_geometry_values(self):
        from desktop.config import ConfigError

        base = dict(token="t" * 32, log_file=None)
        cases = [
            dict(driver="unknown"),
            dict(max_publish_click_retries=3),
            dict(max_publish_click_retries=-1),
            dict(retry_backoff_seconds=-1),
            dict(max_prepare_attempts=4),
            dict(geometry_long_press_ms=500),
            dict(geometry_paste_fallback_offset=(1,)),
        ]
        for overrides in cases:
            with self.subTest(overrides=overrides):
                config = ExecutorConfig(**{**base, **overrides})
                with self.assertRaises(ConfigError):
                    config.validate()

    def test_flat_config_mapping_supports_geometry_fields(self):
        from desktop.config import config_from_mapping

        config = config_from_mapping(
            {
                "driver": "geometry",
                "geometryAllowPublish": True,
                "ocrPython": "D:/dsh/python.exe",
                "maxPublishClickRetries": 2,
                "retryBackoffSeconds": 0.5,
                "maxPrepareAttempts": 2,
                "geometryLongPressMs": 1000,
                "geometryWaitAfterClick": 1.0,
                "geometryPasteFallbackOffset": [10, 12],
            }
        )
        config.validate()
        self.assertEqual(config.driver, "geometry")
        self.assertTrue(config.geometry_allow_publish)
        self.assertEqual(config.ocr_python, "D:/dsh/python.exe")
        self.assertEqual(config.max_publish_click_retries, 2)
        self.assertEqual(config.geometry_paste_fallback_offset, (10, 12))

    def test_build_driver_selects_geometry(self):
        import logging

        from desktop.server import build_driver

        harness = self.make_harness()
        driver = build_driver(harness.config, logging.getLogger("geometry-config-test"))
        self.assertIsInstance(driver, GeometryWechatDriver)
        self.assertEqual(driver.driver_kind, "geometry")
