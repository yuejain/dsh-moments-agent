from __future__ import annotations

import pathlib
from desktop.config import ExecutorError
from desktop.moments_verifier import MomentsVerifier
from desktop.ocr import OcrResult
from desktop.tests.geometry_fixtures import (
    GeometryTestBase,
    TEXT,
    TEXT_SPACED,
    button_frame,
    make_ocr,
    no_button_frame,
    paste_ocr,
    publish_frames,
)
from desktop.wechat_driver import PublishAttemptError


class GeometryPublishTest(GeometryTestBase):
    def test_publish_success_clicks_detected_button(self):
        harness = self.make_harness(
            ocr_responses=[paste_ocr(), make_ocr(TEXT_SPACED), make_ocr(TEXT_SPACED), make_ocr(TEXT_SPACED)],
        )
        harness.open_and_fill()
        harness.arm_frames(*publish_frames(1))
        rgb_before = harness.screen.rgb_calls
        harness.driver.click_publish()
        self.assertTrue(harness.driver._submitted)
        clicks = harness.input.clicks()
        # 绿色按钮中心 ~(510,675)+窗口原点(40,40)
        self.assertTrue(any(abs(x - 550) <= 6 and abs(y - 715) <= 6 for x, y in clicks), clicks)
        # 新一轮：点击前 OCR 截图 + 按钮检测 + 点击后 OCR 截图 + 状态检测
        self.assertEqual(harness.screen.rgb_calls - rgb_before, 4)

    def test_publish_missing_button_never_clicks(self):
        harness = self.make_harness(
            ocr_responses=[paste_ocr(), make_ocr(TEXT_SPACED), make_ocr(TEXT_SPACED)],
        )
        harness.open_and_fill()
        harness.arm_frames(no_button_frame(), no_button_frame())
        before_click_count = harness.input.count("click")
        with self.assertRaises(ExecutorError) as context:
            harness.driver.click_publish()
        self.assertEqual(context.exception.code, "WINDOW_NOT_FOUND")
        self.assertEqual(harness.input.count("click"), before_click_count)
        self.assertFalse(harness.driver._submitted)

    def test_new_editor_session_resets_submitted_flag(self):
        harness = self.make_harness(
            ocr_responses=[paste_ocr(), make_ocr(TEXT_SPACED), make_ocr(TEXT_SPACED), make_ocr(TEXT_SPACED)],
        )
        harness.open_and_fill()
        harness.arm_frames(*publish_frames(1))
        harness.driver.click_publish()
        self.assertTrue(harness.driver._submitted)
        # 新的 prepare/编辑会话必须允许后续 attempt 再次点击发表。
        harness.ocr.responses.append(paste_ocr())
        harness.driver.open_moments_editor()
        self.assertFalse(harness.driver._submitted)

    def test_publish_retry_limit_then_uncertain(self):
        harness = self.make_harness(
            ocr_responses=[
                paste_ocr(),
                make_ocr(TEXT_SPACED),
                make_ocr(TEXT_SPACED),  # 第 1 次点击前 OCR
                make_ocr(TEXT_SPACED),  # 第 1 次点击后 OCR（按钮仍在）
                make_ocr(TEXT_SPACED),  # 第 2 次点击前 OCR
                make_ocr(TEXT_SPACED),  # 第 2 次点击后 OCR（按钮仍在）
            ],
            config_overrides={"max_publish_click_retries": 1},
        )
        harness.open_and_fill()
        harness.arm_frames(*publish_frames(2, last_state="open"))
        click_count_before = harness.input.count("click")
        rgb_before = harness.screen.rgb_calls
        with self.assertRaises(PublishAttemptError) as context:
            harness.driver.click_publish()
        self.assertTrue(context.exception.may_have_submitted)
        self.assertEqual(context.exception.code, "UNCERTAIN")
        # 1 次首点 + 1 次重试 = 2 次发表点击
        self.assertEqual(harness.input.count("click") - click_count_before, 2)
        # 两轮点击各 4 次截图
        self.assertEqual(harness.screen.rgb_calls - rgb_before, 8)

    def test_publish_zero_retries_stops_after_one_click(self):
        harness = self.make_harness(
            ocr_responses=[paste_ocr(), make_ocr(TEXT_SPACED), make_ocr(TEXT_SPACED), make_ocr(TEXT_SPACED)],
            config_overrides={"max_publish_click_retries": 0},
        )
        harness.open_and_fill()
        harness.arm_frames(*publish_frames(1, last_state="open"))
        before = harness.input.count("click")
        with self.assertRaises(PublishAttemptError):
            harness.driver.click_publish()
        self.assertEqual(harness.input.count("click") - before, 1)

    def test_publish_error_toast_after_click_is_uncertain(self):
        harness = self.make_harness(
            ocr_responses=[paste_ocr(), make_ocr(TEXT_SPACED), make_ocr(TEXT_SPACED), make_ocr("文 字 未 发 送")],
        )
        harness.open_and_fill()
        harness.arm_frames(*publish_frames(1))
        rgb_before = harness.screen.rgb_calls
        with self.assertRaises(PublishAttemptError) as context:
            harness.driver.click_publish()
        self.assertEqual(context.exception.code, "UNCERTAIN")
        self.assertTrue(context.exception.may_have_submitted)
        # 点击前 OCR + 按钮检测 + 点击后 OCR（检测到 toast 立即停止，不再检测按钮）
        self.assertEqual(harness.screen.rgb_calls - rgb_before, 3)

    def test_publish_unknown_state_after_click_is_uncertain(self):
        harness = self.make_harness(
            ocr_responses=[
                paste_ocr(),
                make_ocr(TEXT_SPACED),
                make_ocr(TEXT_SPACED),
                OcrResult.unavailable("OCR 挂了"),  # 点击后 OCR 失败 -> unknown
            ],
        )
        harness.open_and_fill()
        harness.arm_frames(no_button_frame(), button_frame(), no_button_frame())
        with self.assertRaises(PublishAttemptError) as context:
            harness.driver.click_publish()
        self.assertEqual(context.exception.code, "UNCERTAIN")
        self.assertTrue(context.exception.may_have_submitted)

    def test_publish_toast_before_first_click_blocks(self):
        harness = self.make_harness(
            ocr_responses=[paste_ocr(), make_ocr(TEXT_SPACED), make_ocr("文 字 未 发 送")],
        )
        harness.open_and_fill()
        before = harness.input.count("click")
        with self.assertRaises(ExecutorError) as context:
            harness.driver.click_publish()
        self.assertEqual(context.exception.code, "WINDOW_BLOCKED")
        self.assertEqual(harness.input.count("click"), before)
        self.assertFalse(harness.driver._submitted)

    def test_publish_content_changed_before_click(self):
        harness = self.make_harness(
            ocr_responses=[paste_ocr(), make_ocr(TEXT_SPACED), make_ocr("完 全 不 同 的 正 文 内 容")],
        )
        harness.open_and_fill()
        before = harness.input.count("click")
        with self.assertRaises(ExecutorError) as context:
            harness.driver.click_publish()
        self.assertEqual(context.exception.code, "CONTENT_CHANGED")
        self.assertEqual(harness.input.count("click"), before)

    def test_publish_disabled_without_geometry_allow_publish(self):
        harness = self.make_harness(
            ocr_responses=[paste_ocr(), make_ocr(TEXT_SPACED)],
            config_overrides={"geometry_allow_publish": False},
        )
        harness.open_and_fill()
        with self.assertRaises(ExecutorError) as context:
            harness.driver.click_publish()
        self.assertEqual(context.exception.code, "PUBLISH_MODE_DISABLED")

    def test_second_click_without_new_prepare_rejected(self):
        harness = self.make_harness(
            ocr_responses=[paste_ocr(), make_ocr(TEXT_SPACED), make_ocr(TEXT_SPACED), make_ocr(TEXT_SPACED)],
        )
        harness.open_and_fill()
        harness.arm_frames(*publish_frames(1))
        harness.driver.click_publish()
        with self.assertRaises(ExecutorError) as context:
            harness.driver.click_publish()
        self.assertEqual(context.exception.code, "ALREADY_SUBMITTED")


class GeometryVerifyTest(GeometryTestBase):
    def test_verify_success_from_feed_ocr(self):
        harness = self.make_harness(ocr_responses=[make_ocr(TEXT_SPACED)])
        evidence = str(harness.config.screenshot_dir) + "/att-verify.png"
        verification = harness.driver.verify_published(TEXT, 0, evidence_path=evidence)
        self.assertTrue(verification.verified)
        self.assertEqual(verification.method, "geometry-ocr")
        self.assertEqual(verification.image_count, 0)
        self.assertIsNotNone(verification.published_at)
        self.assertTrue(pathlib.Path(evidence).is_file())

    def test_verify_error_toast(self):
        harness = self.make_harness(ocr_responses=[make_ocr("文 字 未 发 送")])
        verification = harness.driver.verify_published(TEXT, 0)
        self.assertFalse(verification.verified)
        self.assertTrue(any("发送失败" in note for note in verification.notes))

    def test_verify_text_absent(self):
        harness = self.make_harness(ocr_responses=[make_ocr("朋友圈里的其他内容")])
        verification = harness.driver.verify_published(TEXT, 0)
        self.assertFalse(verification.verified)
        self.assertTrue(any("匹配" in note for note in verification.notes))

    def test_verifier_accepts_feed_fragment_match(self):
        expected = "第一行比较长的正文内容\n第二行比较长的正文内容"
        feed = make_ocr("第一行比较长的正文内容")
        harness = self.make_harness(ocr_responses=[feed])
        verifier = MomentsVerifier(harness.driver, harness.config)
        evidence = str(harness.config.screenshot_dir) + "/att-fragment.png"
        verification = verifier.verify(
            attempt_id="att_fragment",
            expected_text=expected,
            expected_image_count=0,
            evidence_path=evidence,
        )
        self.assertTrue(verification.verified, msg=str(verification.notes))
        self.assertEqual(verification.method, "geometry-ocr")

    def test_verify_image_count_nonzero_rejected(self):
        harness = self.make_harness(ocr_responses=[])
        verification = harness.driver.verify_published(TEXT, 1)
        self.assertFalse(verification.verified)
        self.assertEqual(harness.ocr.calls, [])

    def test_verify_ocr_unavailable(self):
        harness = self.make_harness(ocr_available=False)
        verification = harness.driver.verify_published(TEXT, 0)
        self.assertFalse(verification.verified)
        self.assertTrue(any("OCR_UNAVAILABLE" in note for note in verification.notes))
