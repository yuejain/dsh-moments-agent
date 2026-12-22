from __future__ import annotations

import pathlib
from desktop.tests.geometry_fixtures import (
    GeometryTestBase,
    TEXT,
    TEXT_SPACED,
    make_ocr,
    token_ocr,
)


class GeometryDeleteTest(GeometryTestBase):
    def _delete_config(self, **overrides):
        return {"max_text_length": 2000, **overrides}

    def test_delete_matching_first_post(self):
        find = make_ocr(
            TEXT_SPACED,
            lines=((TEXT_SPACED, (100, 250, 800, 40)),),
        )
        dialog = token_ocr("删 除", (600, 500, 60, 30))
        after = make_ocr("朋友圈里的其他内容")
        harness = self.make_harness(ocr_responses=[find, dialog, after])
        evidence = str(harness.config.screenshot_dir) + "/att-delete.png"
        outcome = harness.driver.delete_published(TEXT, evidence_path=evidence)
        self.assertTrue(outcome.deleted, msg=outcome.message)
        self.assertFalse(outcome.uncertain)
        self.assertTrue(pathlib.Path(evidence).is_file())
        clicks = harness.input.clicks()
        # 首条动态删除图标 (682,733)+窗口原点
        self.assertIn((722, 773), clicks)

    def test_delete_no_match_does_not_click(self):
        harness = self.make_harness(ocr_responses=[make_ocr("只有别人的动态")])
        before = harness.input.count("click")
        outcome = harness.driver.delete_published(TEXT)
        self.assertFalse(outcome.deleted)
        self.assertTrue(outcome.uncertain)
        # 只允许“发现→朋友圈”两次导航点击；没有点垃圾桶/确认删除
        self.assertEqual(harness.input.count("click") - before, 2)

    def test_delete_multiple_matches_refused(self):
        find = make_ocr(
            TEXT_SPACED,
            lines=((TEXT_SPACED, (100, 250, 800, 40)), (TEXT_SPACED, (100, 300, 800, 40))),
        )
        harness = self.make_harness(ocr_responses=[find])
        before = harness.input.count("click")
        outcome = harness.driver.delete_published(TEXT)
        self.assertTrue(outcome.uncertain)
        self.assertIn("多条", outcome.message)
        self.assertEqual(harness.input.count("click") - before, 2)

    def test_delete_bottom_region_refused(self):
        find = make_ocr(TEXT_SPACED, lines=((TEXT_SPACED, (100, 700, 800, 40)),))
        harness = self.make_harness(ocr_responses=[find])
        before = harness.input.count("click")
        outcome = harness.driver.delete_published(TEXT)
        self.assertTrue(outcome.uncertain)
        self.assertIn("区域", outcome.message)
        self.assertEqual(harness.input.count("click") - before, 2)

    def test_delete_without_confirm_dialog_does_not_confirm(self):
        find = make_ocr(TEXT_SPACED, lines=((TEXT_SPACED, (100, 250, 800, 40)),))
        dialog_without_token = make_ocr("确认删除这条朋友圈吗？")
        harness = self.make_harness(ocr_responses=[find, dialog_without_token])
        outcome = harness.driver.delete_published(TEXT)
        self.assertTrue(outcome.uncertain)
        self.assertIn("删除", outcome.message)
        # 只点了导航 + 垃圾桶，没有点确认删除
        self.assertEqual(harness.input.count("click"), 3)

    def test_delete_not_confirmed_after_click(self):
        find = make_ocr(TEXT_SPACED, lines=((TEXT_SPACED, (100, 250, 800, 40)),))
        dialog = token_ocr("删 除", (600, 500, 60, 30))
        after_still = make_ocr(TEXT_SPACED, lines=((TEXT_SPACED, (100, 250, 800, 40)),))
        harness = self.make_harness(ocr_responses=[find, dialog, after_still])
        outcome = harness.driver.delete_published(TEXT)
        self.assertFalse(outcome.deleted)
        self.assertTrue(outcome.uncertain)

    def test_delete_short_text_refused(self):
        harness = self.make_harness(ocr_responses=[])
        outcome = harness.driver.delete_published("短")
        self.assertTrue(outcome.uncertain)
        self.assertEqual(harness.ocr.calls, [])

    def test_delete_permission_disabled(self):
        harness = self.make_harness(ocr_responses=[], config_overrides={"geometry_allow_publish": False})
        outcome = harness.driver.delete_published(TEXT)
        self.assertFalse(outcome.deleted)
        self.assertFalse(outcome.uncertain)
        self.assertEqual(outcome.error_code, "PUBLISH_MODE_DISABLED")

    def test_delete_non_admin(self):
        harness = self.make_harness(ocr_responses=[], admin=False)
        outcome = harness.driver.delete_published(TEXT)
        self.assertTrue(outcome.uncertain)
        self.assertEqual(outcome.error_code, "PRIVILEGE_REQUIRED")

    def test_delete_ocr_unavailable(self):
        harness = self.make_harness(ocr_available=False)
        outcome = harness.driver.delete_published(TEXT)
        self.assertTrue(outcome.uncertain)
        self.assertEqual(outcome.error_code, "OCR_UNAVAILABLE")
