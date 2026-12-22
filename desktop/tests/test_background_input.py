import unittest
from unittest.mock import Mock

from desktop.background_input import BackgroundInputController
from desktop.config import ExecutorConfig, ExecutorError, ConfigError, _config_from_flat


class BackgroundInputTest(unittest.TestCase):
    def setUp(self):
        self.backend = Mock()
        self.backend.available = True
        self.backend.stamp.return_value = (77, 100, 200)
        self.backend.resolve.return_value = (42, 10, 20, 40, (0,0,500,500))
        self.sleep = Mock()
        self.driver = BackgroundInputController(backend=self.backend, sleep_fn=self.sleep)

    def test_focus_only_binds(self):
        self.driver.focus_window(42)
        self.backend.bind.assert_called_once_with(42)
        self.backend.post.assert_not_called()
        with self.assertRaises(ExecutorError): self.driver.focus_window(42, minimized=True)

    def test_click_and_right_click_use_same_resolved_target(self):
        for action, messages in ((self.driver.click,[0x200,0x201,0x202]),(self.driver.right_click,[0x200,0x204,0x205])):
            self.backend.reset_mock()
            action(-100, 50)
            self.assertEqual([call.args[1] for call in self.backend.post.call_args_list],messages)
            self.backend.resolve.assert_called_once_with(-100,50)
            self.assertTrue(all(call.args[0]==self.backend.resolve.return_value for call in self.backend.post.call_args_list))

    def test_long_press_releases_on_interruption(self):
        self.sleep.side_effect=RuntimeError('interrupted')
        with self.assertRaises(RuntimeError): self.driver.long_press(1,2,1000)
        self.assertEqual(self.backend.post.call_args.args[1],0x202)

    def test_focus_or_cursor_change_fails(self):
        self.backend.stamp.side_effect=[(77,100,200),(78,100,200)]
        with self.assertRaises(ExecutorError): self.driver.click(1,2)
        self.assertEqual(self.backend.resolve.call_count,1)

    def test_rejected_message_does_not_retry(self):
        self.backend.post.side_effect=ExecutorError('WINDOW_BLOCKED','denied')
        with self.assertRaises(ExecutorError): self.driver.click(1,2)
        self.assertEqual(self.backend.post.call_count,1)

    def test_long_press_limits(self):
        for value in (0,899,5001):
            with self.assertRaises(ExecutorError): self.driver.long_press(1,2,value)
        self.backend.post.assert_not_called()

    def test_explicit_mode_requires_background_capture(self):
        self.assertFalse(ExecutorConfig().geometry_background_input)
        self.assertTrue(_config_from_flat({'geometryBackgroundInput':True},'.').geometry_background_input)
        with self.assertRaises(ConfigError):
            ExecutorConfig(geometry_background_input=True,geometry_background_capture=False).validate()


if __name__ == '__main__': unittest.main()
