"""The packaged OCR worker stays bounded even after a client deadline expires."""
import os
import sys
import threading
import unittest
from unittest.mock import patch

from desktop.local_ocr import run_ocr
from desktop.config import ExecutorConfig
from desktop.geometry_driver import GeometryWechatDriver
from desktop.ocr import WindowsOcrProvider, default_ocr_python


class FrozenOcrTest(unittest.TestCase):
    def test_frozen_uses_executable_as_runtime_marker(self):
        with patch.object(sys, "frozen", True, create=True):
            self.assertEqual(default_ocr_python(), sys.executable)

    def test_slow_inference_times_out_and_releases_engine_for_next_image(self):
        entered, release = threading.Event(), threading.Event()

        def recognize(image):
            entered.set()
            release.wait(2)
            return {"ok": True, "text": image.decode()}

        with patch("desktop.ocr_engine.recognize", side_effect=recognize):
            try:
                self.assertEqual(run_ocr(b"old", .02)["errorCode"], "OCR_TIMEOUT")
                self.assertTrue(entered.wait(1))
                self.assertEqual(run_ocr(b"busy", .02)["errorCode"], "OCR_TIMEOUT")
            finally:
                release.set()
            self.assertEqual(run_ocr(b"new", 1)["text"], "new")

    @unittest.skipUnless(os.name == "nt", "Windows OCR")
    def test_driver_recovers_from_first_probe_timeout_without_restart(self):
        entered, release = threading.Event(), threading.Event()

        def check():
            entered.set()
            release.wait(2)
            return {"ok": True, "language": "zh-Hans"}

        provider = WindowsOcrProvider(ocr_python=sys.executable, timeout=.1)
        driver = GeometryWechatDriver(ExecutorConfig(), ocr=provider)
        with patch("desktop.ocr_engine.check", side_effect=check):
            try:
                self.assertFalse(driver.ocr_available)
                self.assertTrue(entered.wait(1))
            finally:
                release.set()
            self.assertTrue(driver.ocr_available)
            self.assertEqual(provider.unavailable_reason, "")
