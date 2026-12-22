import unittest
from unittest.mock import Mock

from desktop.config import ExecutorError
from desktop.moments_canvas import _CAMERA, detect_canvas, find_camera
from desktop.ocr import OcrResult, OcrWord, OcrBBox
from desktop.quiet_canvas import bind, scroll


def frame(*, selected=False, cameras=(1056,)):
    rows = [bytearray(1200 * 3) for _ in range(900)]
    for left in cameras:
        for y, row in enumerate(_CAMERA):
            for x, pixel in enumerate(row):
                if pixel == '#':
                    rows[74+y][(left+x)*3:(left+x)*3+3] = b'\xff\xff\xff'
    if selected:
        for y in range(120, 190):
            rows[y][100*3:460*3] = bytes((7, 180, 100))*360
    return 1200, 900, list(map(bytes, rows))


def ocr():
    return OcrResult(available=True, words=[OcrWord('朋友圈', OcrBBox(160, 140, 100, 30))])


class CanvasTest(unittest.TestCase):
    def test_missing_and_ambiguous_camera_rejected(self):
        self.assertIsNone(find_camera(*frame(cameras=())))
        self.assertIsNone(find_camera(*frame(cameras=(800, 1056))))
        self.assertIsNone(find_camera(1200, 900, []))

    def test_selected_row_required_for_embedded_feed(self):
        self.assertIsNone(detect_canvas(ocr(), *frame()))
        self.assertIsNone(detect_canvas(OcrResult(), *frame(selected=True)))
        result = detect_canvas(ocr(), *frame(selected=True))
        self.assertEqual(result['kind'], 'embedded')
        self.assertEqual(result['contentRect'][0], 460)
        self.assertEqual(result['camera']['x'], 1067)

    def test_independent_canvas_does_not_need_sidebar(self):
        self.assertEqual(detect_canvas(None, *frame(), independent=True)['kind'], 'independent')

    def driver(self):
        from desktop.geometry_driver import GeometryWechatDriver
        from desktop.window_locator import WindowInfo
        driver = GeometryWechatDriver.__new__(GeometryWechatDriver)
        driver._quiet = Mock()
        driver._window = WindowInfo(1, '微信', 'Qt51514QWindowIcon', 9,
                                   'Weixin.exe', rect=(-500, 100, 700, 1000), visible=True)
        driver._quiet.main = driver._window
        driver._quiet.bind.return_value = driver._window
        driver._quiet.wait_moments.side_effect = ExecutorError('WINDOW_NOT_FOUND', 'none')
        driver._set_geometry = Mock()
        driver._sleep = Mock()
        driver._capture_rgb = Mock(return_value=frame(selected=True))
        driver._ocr_for_frame = Mock(return_value=ocr())
        driver._assert_window_unchanged = Mock()
        driver._refresh_window_geometry = Mock()
        driver._config = Mock(geometry_quiet_mode=True)
        driver._editor_open = False
        driver._input = Mock()
        return driver

    def test_missing_sns_requires_positive_embedded_recognition(self):
        driver = self.driver()
        self.assertEqual(bind(driver)['kind'], 'embedded')
        driver._capture_rgb.return_value = frame()
        with self.assertRaises(ExecutorError): bind(driver)
        driver._input.click.assert_not_called()

    def test_other_window_errors_never_fall_back(self):
        driver = self.driver()
        driver._quiet.wait_moments.side_effect = ExecutorError('WINDOW_BLOCKED', 'ambiguous')
        with self.assertRaises(ExecutorError): bind(driver)
        driver._quiet.bind.assert_not_called()

    def test_scroll_uses_feed_center_with_negative_window_origin(self):
        driver = self.driver()
        result = scroll(driver, -120, False)
        driver._input.scroll.assert_called_once_with(330, 606, -120, pseudo_activate=False)
        self.assertEqual(result['canvasKind'], 'embedded')
        self.assertFalse(result['scrollVerified'])

    def test_camera_ignores_old_fixed_profile(self):
        driver = self.driver()
        driver._verified_layout = Mock(return_value=True)
        self.assertEqual(driver._camera_screen_point(), (567, 183))
        driver._capture_rgb.return_value = frame(cameras=(800, 1056), selected=True)
        with self.assertRaises(ExecutorError): driver._camera_screen_point()


if __name__ == '__main__':
    unittest.main()
