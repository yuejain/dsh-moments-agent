from __future__ import annotations

from desktop.account_guard import AccountGuard
from desktop.moments_editor import MomentsEditor
from desktop.moments_verifier import MomentsVerifier
from desktop.tests.geometry_fixtures import (
    GeometryTestBase,
    TEXT,
    TEXT_SPACED,
    make_ocr,
    no_button_frame,
    paste_ocr,
    publish_frames,
)


class GeometryEditorIntegrationTest(GeometryTestBase):
    def test_prepare_then_publish_then_verify(self):
        harness = self.make_harness(
            ocr_responses=[
                paste_ocr(),  # open_moments_editor
                make_ocr(TEXT_SPACED),  # fill_text OCR 校验
                make_ocr(TEXT_SPACED),  # prepare read_back
                make_ocr(TEXT_SPACED),  # publish 前 read_back
                make_ocr(TEXT_SPACED),  # click 前 OCR
                make_ocr(TEXT_SPACED),  # click 后状态 OCR
                make_ocr(TEXT_SPACED),  # verify feed OCR
            ],
        )
        config = harness.config
        guard = AccountGuard(
            expected_account_id=config.expected_account_id,
            supported_versions=config.supported_versions,
            trusted_account_source=config.trusted_account_source,
            assumed_client_version=config.assumed_client_version,
        )
        verifier = MomentsVerifier(harness.driver, config)
        editor = MomentsEditor(harness.driver, guard, config, verifier)
        request = {
            "taskId": "task_geo_1",
            "attemptId": "att_geo_1",
            "text": TEXT,
            "assetPaths": [],
            "visibility": "PUBLIC",
            "contentHash": "a" * 64,
            "accountId": "wxid_test",
            "screenshotDir": str(config.screenshot_dir),
        }
        prepare = editor.prepare(request)
        self.assertTrue(prepare.ok, msg=prepare.message)
        self.assertTrue(prepare.prepared)
        self.assertTrue(prepare.text_matched)
        self.assertIsNotNone(prepare.snapshot)
        self.assertFalse(harness.driver._submitted)  # prepare 不点击发表

        # prepare 阶段的 OCR 截图会使用默认截图；发布前再装载按钮/关闭帧。
        # editor.publish 会先做一次 read_back OCR，因此多准备一帧默认截图。
        harness.arm_frames(no_button_frame(), *publish_frames(1))
        publish_request = {
            "taskId": "task_geo_1",
            "attemptId": "att_geo_1",
            "contentHash": "a" * 64,
            "accountId": "wxid_test",
            "approvalId": "apr_geo_1",
        }
        published = editor.publish(
            prepare.snapshot, publish_request, allow_publish=True
        )
        self.assertTrue(published.ok, msg=published.message)
        self.assertTrue(published.submitted)
        self.assertTrue(published.verified)
        self.assertFalse(published.uncertain)
        self.assertIsNotNone(published.verification)
