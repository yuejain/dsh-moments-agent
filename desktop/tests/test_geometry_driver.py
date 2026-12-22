"""几何驱动测试：全注入（截图/OCR/鼠标/剪贴板/管理员判定/sleep），不触碰真实微信。

覆盖：status、prepare 导航/长按/粘贴（OCR 与 fallback）、OCR 读回、
图片模式拒绝、可见范围、点击发表（缺按钮/有限重试/错误 toast/超时）、
发布后 OCR 核验、删除/回滚、非管理员 PRIVILEGE_REQUIRED、OCR 不可用、
server /moments/delete 端点与 status 扩展字段、MomentsEditor 全链路。
"""
from __future__ import annotations

if __package__ in (None, ""):
    import sys
    from pathlib import Path
    sys.path.insert(0, str(Path(__file__).resolve().parents[2]))

import unittest
from desktop.config import ExecutorError
from desktop.tests.geometry_fixtures import (
    GeometryHarness,
    GeometryTestBase,
    TEXT,
    TEXT_SPACED,
    editor_only_ocr,
    main_window,
    make_locator,
    make_ocr,
    paste_ocr,
)


class GeometryStatusTest(GeometryTestBase):
    def test_status_reports_geometry_capabilities(self):
        harness = self.make_harness()
        status = harness.driver.get_status()
        self.assertTrue(status.running)
        self.assertTrue(status.logged_in)
        self.assertIsNone(status.account_id)  # 绝不猜测 wxid
        self.assertEqual(status.version, "4.1.10.27")
        self.assertTrue(status.supported)
        self.assertEqual(harness.driver.driver_kind, "geometry")
        self.assertFalse(harness.driver.requires_uia)
        self.assertTrue(harness.driver.supports_delete)
        self.assertTrue(harness.driver.ocr_available)
        self.assertTrue(harness.driver.admin_privilege)
        joined = " ".join(status.notes)
        self.assertIn("geometry", joined)
        self.assertIn("OCR 可用", joined)

    def test_status_warns_when_not_admin(self):
        harness = self.make_harness(admin=False)
        status = harness.driver.get_status()
        self.assertFalse(harness.driver.admin_privilege)
        self.assertIn("管理员", " ".join(status.notes))

    def test_status_reports_ocr_unavailable(self):
        harness = self.make_harness(ocr_available=False)
        status = harness.driver.get_status()
        self.assertFalse(harness.driver.ocr_available)
        self.assertIn("OCR 不可用", " ".join(status.notes))

    def test_status_unsupported_version(self):
        harness = self.make_harness(locator=make_locator(version="4.1.15.13"))
        status = harness.driver.get_status()
        self.assertEqual(status.version, "4.1.15.13")
        self.assertFalse(status.supported)

    def test_status_not_running_and_not_logged_in(self):
        not_running = self.make_harness(locator=make_locator(running=False))
        status = not_running.driver.get_status()
        self.assertFalse(status.running)
        self.assertIn("未运行", " ".join(status.notes))

        not_logged = self.make_harness(locator=make_locator(logged_in=False))
        status2 = not_logged.driver.get_status()
        self.assertTrue(status2.running)
        self.assertFalse(status2.logged_in)


class GeometryPrepareTest(GeometryTestBase):
    def test_open_editor_uses_geometry_clicks_and_long_press(self):
        harness = self.make_harness(ocr_responses=[paste_ocr()])
        harness.driver.open_moments_editor()
        self.assertTrue(harness.driver._editor_open)
        long_presses = [event for event in harness.input.events if event[0] == "long_press"]
        self.assertEqual(len(long_presses), 1)
        self.assertEqual(long_presses[0][3], 900)
        # 发现(58,361)+窗口原点 -> (98,401)；朋友圈入口(180,152) -> (220,192)
        self.assertIn((98, 401), harness.input.clicks())
        self.assertIn((220, 192), harness.input.clicks())
        self.assertEqual(harness.input.count("right_click"), 1)
        # OCR 定位粘贴：bbox(500,240,60,24) 中心 (530,252) + 窗口原点 (40,40)
        self.assertEqual(harness.driver._paste_point, (570, 292))

    def test_paste_menu_fallback_offset(self):
        # 两次屏幕 OCR 都看不到“粘贴”，但能看到编辑器 → 使用实测 fallback 偏移并继续。
        harness = self.make_harness(
            ocr_responses=[editor_only_ocr(), editor_only_ocr(), make_ocr(TEXT_SPACED)]
        )
        harness.open_and_fill()
        text_point = (500 + 40, 220 + 40)  # editor_text profile + 窗口原点
        offset = harness.config.geometry_paste_fallback_offset
        expected = (text_point[0] + offset[0], text_point[1] + offset[1])
        self.assertEqual(harness.driver._paste_point, expected)
        # 粘贴点击（fill_text 的第一次 click）应落在 fallback 点
        clicks = harness.input.clicks()
        self.assertIn(expected, clicks)
        self.assertEqual(harness.clipboard.sets, [TEXT])
        self.assertEqual(harness.clipboard.clears, 1)
        self.assertEqual(harness.input.count("right_click"), 2)

    def test_open_editor_retries_on_window_not_found(self):
        harness = self.make_harness(
            ocr_responses=[paste_ocr(), paste_ocr()],
            fail_rgb_times=1,
        )
        # 第一次 _capture_ocr 的 capture_rgb 抛 WINDOW_NOT_FOUND -> 白名单重试
        harness.driver.open_moments_editor()
        self.assertTrue(harness.driver._editor_open)
        self.assertEqual(harness.input.count("long_press"), 2)
        self.assertTrue(any(s > 0 for s in harness.sleeps))

    def test_fill_text_retries_then_succeeds(self):
        harness = self.make_harness(
            ocr_responses=[
                paste_ocr(),  # open_moments_editor 的粘贴菜单 OCR
                make_ocr("错 误 的 内 容"),  # 第一次粘贴后 OCR 不匹配
                paste_ocr(),  # 重新打开粘贴菜单
                make_ocr(TEXT_SPACED),  # 第二次粘贴后匹配
            ]
        )
        harness.open_and_fill()
        self.assertEqual(harness.driver._editor_text, TEXT)
        self.assertEqual(harness.clipboard.clears, 1)
        self.assertEqual(harness.input.count("right_click"), 2)

    def test_fill_text_all_attempts_mismatch(self):
        harness = self.make_harness(
            ocr_responses=[
                paste_ocr(),
                make_ocr("错 误 一"),
                paste_ocr(),
                make_ocr("错 误 二"),
                paste_ocr(),
                make_ocr("错 误 三"),
            ]
        )
        harness.driver.open_moments_editor()
        with self.assertRaises(ExecutorError) as context:
            harness.driver.fill_text(TEXT)
        self.assertEqual(context.exception.code, "CONTENT_CHANGED")
        self.assertEqual(harness.clipboard.clears, 1)

    def test_fill_text_clipboard_failure_does_not_paste(self):
        harness = self.make_harness(ocr_responses=[paste_ocr()], clipboard_ok=False)
        harness.driver.open_moments_editor()
        with self.assertRaises(ExecutorError) as context:
            harness.driver.fill_text(TEXT)
        self.assertEqual(context.exception.code, "DESKTOP_UNSUPPORTED")
        self.assertEqual(harness.input.clicks()[-1] in [(570, 292)], False)  # 未执行粘贴点击

    def test_read_back_returns_ocr_text_and_image_count_zero(self):
        harness = self.make_harness(ocr_responses=[paste_ocr(), make_ocr(TEXT_SPACED), make_ocr(TEXT_SPACED)])
        harness.open_and_fill()
        visible, images = harness.driver.read_back()
        self.assertTrue(harness.driver.matches_expected_text(visible, TEXT))
        self.assertIn("系统", visible.replace(" ", ""))
        self.assertEqual(images, 0)

    def test_add_images_unsupported(self):
        harness = self.make_harness(ocr_responses=[paste_ocr()])
        with self.assertRaises(ExecutorError) as context:
            harness.driver.add_images(["a.png"])
        self.assertEqual(context.exception.code, "DESKTOP_UNSUPPORTED")

    def test_visibility_only_public(self):
        harness = self.make_harness(ocr_responses=[paste_ocr()])
        harness.driver.set_visibility("PUBLIC")
        self.assertTrue(harness.driver.supports_visibility("PUBLIC"))
        with self.assertRaises(ExecutorError) as context:
            harness.driver.set_visibility("PRIVATE")
        self.assertEqual(context.exception.code, "DESKTOP_UNSUPPORTED")

    def test_non_admin_prepare_requires_privilege(self):
        harness = self.make_harness(admin=False, ocr_responses=[])
        with self.assertRaises(ExecutorError) as context:
            harness.driver.open_moments_editor()
        self.assertEqual(context.exception.code, "PRIVILEGE_REQUIRED")
        self.assertEqual(harness.input.events, [])

    def test_ocr_unavailable_prepare(self):
        harness = self.make_harness(ocr_available=False, ocr_responses=[])
        with self.assertRaises(ExecutorError) as context:
            harness.driver.open_moments_editor()
        self.assertEqual(context.exception.code, "OCR_UNAVAILABLE")


if __name__ == "__main__":
    unittest.main()
