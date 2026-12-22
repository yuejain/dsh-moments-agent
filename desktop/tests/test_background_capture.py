import unittest
from dataclasses import replace
from unittest.mock import Mock

from desktop.background_capture import capture_scene
from desktop.offscreen import parked_window
from desktop.window_locator import WindowInfo
from desktop.config import ExecutorError, ExecutorConfig, _config_from_flat, _config_from_nested_moments


def window(hwnd=1, rect=(-10, -10, -6, -6), pid=7, **kwargs):
    return WindowInfo(hwnd, '', 'Qt', pid, 'Weixin.exe', rect=rect, visible=True, **kwargs)


def frame(w, color):
    return w.width, w.height, [bytes(color) * w.width if y else bytes((color[0]+1, *color[1:])) + bytes(color) * (w.width-1) for y in range(w.height)]


class BackgroundCaptureTest(unittest.TestCase):
    def setUp(self):
        self.main = window()
        self.locator = Mock()
        self.locator.list_windows.return_value = [self.main]
        self.locator.capture_window_rgb.return_value = frame(self.main, (10, 20, 30))

    def test_negative_coordinates_and_clipped_overlay(self):
        menu = window(2, (-11, -11, -8, -8))
        editor = window(3, (-10, -10, -7, -7))
        foreign = window(4, pid=8)
        below = window(5)
        self.locator.list_windows.return_value = [foreign, menu, editor, self.main, below]
        frames = {1: frame(self.main, (10,20,30)), 2: frame(menu, (40,50,60)), 3: frame(editor, (70,80,90))}
        self.locator.capture_window_rgb.side_effect = lambda hwnd, **_: frames[hwnd]
        _, _, rows = capture_scene(self.locator, self.main)
        self.assertEqual(rows[0][:6], bytes((40,50,60))*2)
        self.assertEqual(rows[0][6:9], bytes((70,80,90)))
        self.assertEqual(rows[3], bytes((10,20,30))*4)
        self.assertEqual([c.args[0] for c in self.locator.capture_window_rgb.call_args_list], [1,3,2])

    def test_minimized_and_reused_handle_rejected(self):
        for change in ({'minimized':True}, {'process_id':8}, {'visible':False}, {'rect':(0,0,4,4)}):
            self.locator.list_windows.return_value = [replace(self.main, **change)]
            with self.assertRaises(ExecutorError): capture_scene(self.locator,self.main)
        self.locator.capture_window_rgb.assert_not_called()

    def test_blank_incomplete_and_resized_frame_rejected(self):
        for f in ((4,4,[bytes(12)]*4), (4,4,[bytes((255,0,0))*4]*4), (4,4,[b'abc']), (1,1,[b'abc'])):
            self.locator.capture_window_rgb.return_value=f
            with self.assertRaises(ExecutorError): capture_scene(self.locator,self.main)

    def test_topology_race_and_deadline_rejected(self):
        self.locator.list_windows.side_effect=[[self.main],[window(2),self.main]]
        with self.assertRaises(ExecutorError): capture_scene(self.locator,self.main)
        self.locator.list_windows.side_effect=None
        with self.assertRaises(ExecutorError): capture_scene(self.locator,self.main,timeout=0)

    def test_capture_failure_never_falls_back(self):
        self.locator.capture_window_rgb.side_effect=ExecutorError('WINDOW_BLOCKED','failed')
        with self.assertRaises(ExecutorError): capture_scene(self.locator,self.main)
        self.locator.capture_screen_rgb.assert_not_called()

    def test_config_roundtrip(self):
        self.assertTrue(ExecutorConfig().geometry_background_capture)
        self.assertTrue(_config_from_flat({'geometryBackgroundCapture':True},'.').geometry_background_capture)
        self.assertTrue(_config_from_nested_moments({'desktopExecutor':{'geometryBackgroundCapture':True}},'.').geometry_background_capture)

    def test_restore_on_capture_exception(self):
        state=[self.main]
        self.locator.list_windows.side_effect=lambda:list(state)
        placement=Mock()
        placement.destination.return_value=(-100,0)
        def move(w,x,y): state[0]=replace(w,rect=(x,y,x+w.width,y+w.height))
        placement.move.side_effect=move
        with self.assertRaisesRegex(RuntimeError,'capture failed'):
            with parked_window(self.locator,self.main,placement=placement) as moved:
                self.assertEqual(moved.rect,(-100,0,-96,4))
                raise RuntimeError('capture failed')
        self.assertEqual(state[0].rect,self.main.rect)
        self.assertEqual(placement.move.call_count,2)

    def test_popup_prevents_parking(self):
        self.locator.list_windows.return_value=[window(2),self.main]
        placement=Mock()
        with self.assertRaises(ExecutorError):
            with parked_window(self.locator,self.main,placement=placement): pass
        placement.move.assert_not_called()


if __name__=='__main__': unittest.main()
