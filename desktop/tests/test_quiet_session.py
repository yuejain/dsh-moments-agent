import threading
import unittest
from dataclasses import replace
from contextlib import contextmanager
from unittest.mock import Mock, patch

from desktop.background_capture import is_moments_window, is_content_window, capture_scene
from desktop.background_input import BackgroundInputController, Win32MessageBackend
from desktop.config import ExecutorConfig, ConfigError, ExecutorError, config_from_mapping
from desktop.quiet_session import QuietSession, driver_session
from desktop.window_locator import WindowInfo, WindowLocator
from desktop.moments_editor import quiet_operation, PrepareOutcome, PublishOutcome
from desktop.geometry_driver import GeometryWechatDriver


def window(hwnd=1, cls='WeChatMainWndForPC', title='微信', pid=9, rect=(-500, -200, 700, 700)):
    return WindowInfo(hwnd, title, cls, pid, 'Weixin.exe', rect=rect, visible=True)


class QuietSessionTest(unittest.TestCase):
    def setUp(self):
        self.main = window()
        self.sns = window(2, 'mmui::SNSWindow', '朋友圈', rect=(1000, 0, 1400, 600))
        self.state = [self.main]
        self.locator = Mock()
        self.locator.list_windows.side_effect = lambda **kw: list(self.state)
        self.input, self.veil, self.watcher = Mock(), Mock(), Mock()
        self.veil.snapshot.side_effect = lambda w: ('original', w.hwnd)
        self.session = QuietSession(self.locator, self.input, self.main, veil=self.veil,
            watcher_factory=lambda pid, callback: self.watcher, focus_guard=Mock())

    def test_main_then_sns_bind_and_restore_both(self):
        with self.session:
            self.watcher.start.assert_called_once()
            self.assertEqual(self.session.current(), self.main)
            self.state.insert(0, self.sns)
            self.assertEqual(self.session.wait_moments(), self.sns)
            self.assertEqual(self.session.current(), self.sns)
            self.input.focus_window.assert_called_with(2, minimized=False)
        self.assertEqual([c.args[0].hwnd for c in self.veil.restore.call_args_list], [2, 1])

    def test_foreign_pid_and_unrelated_classes_ignored(self):
        self.state += [replace(self.sns, process_id=10), window(3, 'IME', '')]
        with self.session:
            self.assertIsNone(self.session.moments())
        self.assertEqual(self.veil.conceal.call_count, 1)

    def test_foreground_wechat_not_made_invisible(self):
        with patch('desktop.quiet_session.wl.foreground_window', return_value=1):
            with self.assertRaises(ExecutorError):
                with self.session: pass
        self.veil.conceal.assert_not_called()

    def test_late_popup_focus_steal_aborts(self):
        with patch('desktop.quiet_session.wl.foreground_window', return_value=100):
            with self.session:
                with patch('desktop.quiet_session.wl.foreground_window', return_value=2):
                    self.session.focus_guard.check.side_effect = ExecutorError('WINDOW_BLOCKED', 'target entered foreground')
                    with self.assertRaises(ExecutorError): self.session.check()

    def test_known_class_concealed_before_title_and_visibility(self):
        self.state += [replace(self.sns, visible=False, title='')]
        with self.session:
            self.assertEqual(self.veil.conceal.call_count, 2)
            self.assertIsNone(self.session.moments())

    def test_ambiguous_candidates_fail(self):
        self.state += [self.sns, replace(self.sns, hwnd=3)]
        with self.session:
            with self.assertRaises(ExecutorError): self.session.wait_moments()

    def test_partial_hide_failure_still_restores(self):
        self.veil.conceal.side_effect = RuntimeError('partial failure')
        with self.assertRaises(RuntimeError):
            with self.session: pass
        self.veil.restore.assert_called_once_with(self.main, ('original', 1))

    def test_exception_restores_and_stops_watcher(self):
        with self.assertRaisesRegex(RuntimeError, 'test'):
            with self.session: raise RuntimeError('test')
        self.watcher.stop.assert_called_once()
        self.veil.restore.assert_called_once()
        self.session.scan()
        self.assertEqual(self.veil.conceal.call_count, 1)

    def test_enumeration_failure_still_restores_marked_window_and_unhooks(self):
        with self.assertRaises(ExecutorError):
            with self.session:
                self.locator.list_windows.side_effect = RuntimeError('enumeration failed')
        self.veil.restore.assert_called_once_with(self.main, ('original', 1))
        self.session.focus_guard.close.assert_called_once()
        self.assertEqual(self.input.isolation_guard, self.session.previous_input_guard)

    def test_restore_failure_does_not_skip_other_windows(self):
        self.state += [self.sns]
        self.veil.restore.side_effect = [RuntimeError('failure'), None]
        with self.assertRaises(ExecutorError):
            with self.session: pass
        self.assertEqual(self.veil.restore.call_count, 2)

    def test_restore_identity_check_failure_still_unhooks(self):
        with self.assertRaises(ExecutorError):
            with self.session:
                self.locator.list_windows.side_effect = RuntimeError('enumeration failed')
                self.veil.owns.side_effect = RuntimeError('property lookup failed')
        self.session.focus_guard.close.assert_called_once()
        self.assertEqual(self.input.isolation_guard, self.session.previous_input_guard)

    def test_reused_or_closed_handle_not_restored(self):
        with self.session:
            self.state[:] = [replace(self.main, process_id=100)]
        self.veil.restore.assert_not_called()

    def test_moved_minimized_hidden_target_fails(self):
        for changes in ({'rect': (0, 0, 1200, 900)}, {'minimized': True}, {'visible': False}):
            self.state[:] = [replace(self.main, **changes)]
            with self.assertRaises(ExecutorError): self.session.current()

    def test_cancel_timeout_and_hook_failure(self):
        event = threading.Event()
        self.session.cancel_event = event
        event.set()
        with self.assertRaises(ExecutorError) as caught: self.session.wait_moments()
        self.assertEqual(caught.exception.code, 'CANCELLED')
        event.clear()
        with self.assertRaises(ExecutorError): self.session.wait_moments(timeout=0)
        self.session.deadline = 0
        with self.assertRaises(ExecutorError): self.session.check()

    def test_sns_destroyed_does_not_fall_back_to_main(self):
        with self.session:
            self.state += [self.sns]
            self.session.wait_moments()
            self.state.remove(self.sns)
            with self.assertRaises(ExecutorError): self.session.current()

    def test_identity_variants(self):
        for cls in ('SnsWnd', 'mmui::SNSWindow', 'Qt51514QWindowIcon'):
            self.assertTrue(is_moments_window(window(cls=cls, title='朋友圈')))
            self.assertTrue(is_content_window(window(cls=cls)))
        self.assertFalse(is_moments_window(window(cls='Browser', title='朋友圈')))
        self.assertFalse(is_moments_window(window(cls='mmui::SNSWindow', title='')))

    def test_capture_sns_outside_main_uses_own_canvas(self):
        sns = replace(self.sns, rect=(1000, 0, 1002, 2))
        self.state[:] = [sns, self.main]
        frame = (2, 2, [b'abcdef', b'ghijkl'])
        self.locator.capture_window_rgb.return_value = frame
        self.assertEqual(capture_scene(self.locator, sns), frame)
        self.locator.capture_window_rgb.assert_called_once_with(2, timeout=unittest.mock.ANY)


class ScrollTest(unittest.TestCase):
    def setUp(self):
        self.backend = Mock()
        self.backend.stamp.return_value = (1, 10, 20)
        self.backend.resolve.return_value = (4, 10, 20, 2, (-100, -100, 500, 500))
        self.backend.client_to_screen.return_value = (-90, -80)
        self.input = BackgroundInputController(backend=self.backend, sleep_fn=Mock())

    def test_signed_screen_point_and_negative_delta(self):
        self.input.scroll(-90, -80, -240)
        self.backend.client_to_screen.assert_called_once_with(4, 10, 20)
        self.backend.post.assert_called_once_with(self.backend.resolve.return_value,
            0x20A, 0xff100000, screen_point=(-90, -80))

    def test_activate_optional_and_top_level(self):
        self.input.scroll(-90, -80, pseudo_activate=True)
        first = self.backend.post.call_args_list[0]
        self.assertEqual(first.args, ((2, 0, 0, 2, (-100, -100, 500, 500)), 6, 1))

    def test_activation_focus_change_aborts_before_scroll(self):
        self.backend.stamp.side_effect = [(1, 10, 20), (2, 10, 20)]
        with self.assertRaises(ExecutorError): self.input.scroll(-90, -80, pseudo_activate=True)
        self.assertEqual(self.backend.post.call_count, 1)

    def test_mapping_race_stops_before_message(self):
        self.backend.client_to_screen.return_value = (10, 20)
        with self.assertRaises(ExecutorError): self.input.scroll(-90, -80)
        self.backend.post.assert_not_called()

    def test_bad_delta(self):
        for delta in (0, True, 1.5, -32769, 32768):
            with self.assertRaises(ExecutorError): self.input.scroll(-90, -80, delta)
        self.backend.post.assert_not_called()

    def test_native_message_packing_and_overflow(self):
        backend = Win32MessageBackend.__new__(Win32MessageBackend)
        backend.main = window()
        backend.validate = Mock()
        backend.user32 = Mock()
        backend.locator = Mock()
        backend.locator.list_windows.return_value = [backend.main]
        target = (1, 10, 20, 1, backend.main.rect)
        with patch('desktop.background_input.window_process_id', return_value=9):
            backend.post(target, 0x20A, 0xff880000, screen_point=(-90, -80))
            backend.user32.PostMessageW.assert_called_once_with(1, 0x20A, 0xff880000, 0xffb0ffa6)
            with self.assertRaises(ExecutorError): backend.post(target, 0x20A, 0, screen_point=(-32769, 0))
            with self.assertRaises(ExecutorError): backend.post(target, 0x20A, 0)


class QuietConfigTest(unittest.TestCase):
    def test_process_scoped_enumeration(self):
        locator = WindowLocator(windows=[window(), window(2, pid=10)])
        self.assertEqual([w.hwnd for w in locator.list_windows(process_id=9)], [1])

    def test_cli_selects_quiet_without_enabling_publish(self):
        from desktop.server import build_parser, build_config
        config = build_config(build_parser().parse_args(['--quiet-background']))
        self.assertEqual(config.driver, 'geometry')
        self.assertTrue(config.geometry_quiet_mode)
        self.assertTrue(config.geometry_background_input)
        self.assertFalse(config.effective_geometry_publish)

    def test_config_flat_nested_and_gate(self):
        self.assertFalse(ExecutorConfig().geometry_quiet_mode)
        for raw in ({'geometryQuietMode': True}, {'desktopExecutor': {'geometryQuietMode': True}}):
            self.assertTrue(config_from_mapping(raw).geometry_quiet_mode)
        for args in ({}, {'driver': 'geometry'}, {'driver': 'geometry', 'geometry_background_input': True, 'geometry_background_capture': False}):
            with self.assertRaises(ConfigError): ExecutorConfig(geometry_quiet_mode=True, **args).validate()
        ExecutorConfig(driver='geometry', geometry_quiet_mode=True, geometry_background_input=True).validate()

    def test_driver_scope_always_restores(self):
        driver = Mock(_quiet_scope=False, _quiet=None)
        lease = Mock()
        with self.assertRaises(RuntimeError):
            with driver_session(driver):
                driver._quiet = lease
                raise RuntimeError('operation failed')
        lease.close.assert_called_once()
        self.assertIsNone(driver._quiet)
        self.assertFalse(driver._quiet_scope)

    def test_orchestrator_restore_failure_invalidates_prepare(self):
        @quiet_operation
        def prepare(self): return PrepareOutcome(ok=True, prepared=True)
        @contextmanager
        def scope(*args):
            yield
            raise ExecutorError('WINDOW_BLOCKED', 'restore failed')
        owner = Mock(_config=ExecutorConfig(geometry_quiet_mode=True))
        owner._driver.execution_session = scope
        self.assertFalse(prepare(owner).prepared)

    def test_orchestrator_restore_failure_keeps_publish_uncertain(self):
        @quiet_operation
        def publish(self): return PublishOutcome(ok=True, submitted=True, verified=True)
        @contextmanager
        def scope(*args):
            yield
            raise ExecutorError('WINDOW_BLOCKED', 'restore failed')
        owner = Mock(_config=ExecutorConfig(geometry_quiet_mode=True))
        owner._driver.execution_session = scope
        owner._driver._submitted = True
        outcome = publish(owner)
        self.assertTrue(outcome.uncertain)
        self.assertTrue(outcome.submitted)
        self.assertFalse(outcome.verified)


class QuietGeometryTest(unittest.TestCase):
    def setUp(self):
        self.driver = GeometryWechatDriver.__new__(GeometryWechatDriver)
        self.driver._config = ExecutorConfig(driver='geometry', geometry_quiet_mode=True, geometry_background_input=True)
        self.driver._quiet = Mock()
        self.driver._quiet.main = window()
        self.sns = window(2, 'mmui::SNSWindow', '朋友圈', rect=(1000, 100, 2200, 1000))
        self.driver._window = self.sns
        self.driver._quiet.current.return_value = self.sns
        self.driver._set_geometry = Mock()
        self.driver._locator = Mock()

    def test_refresh_keeps_sns_canvas_not_main(self):
        self.driver._refresh_window_geometry()
        self.assertEqual(self.driver._window, self.sns)
        self.driver._locator.find_main_window.assert_not_called()
        self.assertFalse(self.driver._verified_layout())

    def test_scroll_center_uses_sns_canvas_and_reports_only_frame_change(self):
        self.driver._editor_open = False
        from desktop.tests.test_moments_canvas import frame
        before = frame()
        self.driver._capture_rgb = Mock(side_effect=[before, (1200, 900, [b'changed'])])
        self.driver._input = Mock()
        self.driver._sleep = Mock()
        result = self.driver.scroll_moments()
        self.driver._input.scroll.assert_called_once_with(1600, 550, -120, pseudo_activate=False)
        self.assertTrue(result['frameChanged'])
        self.assertFalse(result['scrollVerified'])

    def test_live_editor_blocks_scroll(self):
        self.driver._editor_open = True
        self.driver._input = Mock()
        with self.assertRaises(ExecutorError): self.driver.scroll_moments()
        self.driver._input.scroll.assert_not_called()

    def test_navigation_rebinds_canvas_before_camera_input(self):
        driver = self.driver
        driver._require_geometry_ready = Mock()
        driver._check_cancel = Mock()
        driver._focus_window = Mock()
        driver._normalize_window = Mock()
        driver._geometry = Mock()
        driver._click_named = Mock()
        driver._sleep = Mock()
        driver._quiet.moments.return_value = None
        driver._quiet.wait_moments.return_value = self.sns
        driver._input = Mock()
        driver._open_paste_menu = Mock()
        driver._logger = Mock()
        from desktop.tests.test_moments_canvas import frame
        driver._capture_rgb = Mock(return_value=frame())
        driver._assert_window_unchanged = Mock()
        def camera():
            self.assertEqual(driver._window, self.sns)
            driver._quiet.wait_moments.assert_called_once()
            return 1300, 120
        driver._camera_screen_point = camera
        driver.open_moments_editor()
        self.assertEqual([call.args[0] for call in driver._click_named.call_args_list], ['discover', 'moments_entry'])
        driver._input.long_press.assert_called_once_with(1300, 120, 900)
        self.assertTrue(driver._editor_open)


class TargetRoutingTest(unittest.TestCase):
    def setUp(self):
        self.backend = Win32MessageBackend(locator=Mock())
        self.main = window(rect=(0, 0, 1200, 900))
        self.backend.main = self.main
        self.backend.locator.list_windows.return_value = [self.main]
        self.backend.user32 = Mock()
        self.backend.user32.ScreenToClient.return_value = True
        def rect(hwnd, pointer):
            pointer._obj.left, pointer._obj.top = 0, 0
            pointer._obj.right, pointer._obj.bottom = 1200, 900
            return True
        self.backend.user32.GetClientRect.side_effect = rect
        self.backend.user32.GetWindowRect.side_effect = rect
        self.backend.user32.GetWindow.return_value = 0
        self.backend.get_style = Mock(return_value=0)

    def test_bound_canvas_excludes_below_window_and_foreign_overlay(self):
        self.backend.locator.list_windows.return_value = [replace(self.main, hwnd=3, process_id=99), self.main, replace(self.main, hwnd=2)]
        self.assertEqual(self.backend.resolve(10, 20)[0], 1)

    def test_overlapping_chat_window_is_excluded_after_relay(self):
        chat = replace(self.main, hwnd=42, title='微信')
        self.backend.root_hwnd = chat.hwnd
        self.backend.main = replace(self.main, title='朋友圈')
        self.backend.locator.list_windows.return_value = [chat, self.backend.main]
        self.assertEqual(self.backend.resolve(10, 20)[0], self.backend.main.hwnd)

    def test_point_outside_canvas_and_client_rect_rejected(self):
        with self.assertRaises(ExecutorError): self.backend.resolve(1300, 20)
        def move(hwnd, pointer):
            pointer._obj.y = -1
            return True
        self.backend.user32.ScreenToClient.side_effect = move
        with self.assertRaises(ExecutorError): self.backend.resolve(10, 20)

    def test_child_geometry_routes_without_hit_test(self):
        self.backend.user32.GetWindow.side_effect = [2, 0]
        with patch('desktop.background_input.window_process_id', return_value=9):
            self.assertEqual(self.backend.resolve(10, 20)[0], 2)

    def test_child_z_order_cycle_fails(self):
        self.backend.user32.GetWindow.return_value = 2
        with patch('desktop.background_input.window_process_id', return_value=9):
            with self.assertRaises(ExecutorError): self.backend._child_at(1, 1500, 10)

    def test_reparented_child_not_sent_message(self):
        self.backend.user32.IsChild.return_value = False
        with patch('desktop.background_input.window_process_id', return_value=9):
            with self.assertRaises(ExecutorError): self.backend.post((2, 10, 20, 1, self.main.rect), 0x201, 1)
        self.backend.user32.PostMessageW.assert_not_called()

    def test_focus_and_mouse_diagnostics_are_distinct(self):
        backend = Mock()
        controller = BackgroundInputController(backend=backend)
        backend.stamp.return_value = (2, 10, 20)
        with self.assertRaises(ExecutorError) as caught:
            controller._assert_stamp((1, 10, 20), 'changed')
        self.assertEqual(caught.exception.details, {'foregroundChanged': True, 'cursorChanged': False})


if __name__ == '__main__': unittest.main()
