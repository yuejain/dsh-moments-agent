from __future__ import annotations

import pathlib
import shutil
import tempfile
import unittest
from desktop.tests.test_geometry_rgb import make_rows
from desktop.config import ExecutorConfig, ExecutorError, WechatInstallation
from desktop.geometry_driver import ClipboardController, GeometryWechatDriver, InputController
from desktop.ocr import OcrBBox, OcrLine, OcrProvider, OcrResult, OcrWord
from desktop.window_locator import ProcessInfo, WindowInfo, WindowLocator, solid_png


TEXT = "【系统测试】这是一条用于几何驱动单元测试的纯文字朋友圈正文，不进行任何真实发布。"


def spaced_text(text: str) -> str:
    """模拟 OCR 在每个字符之间插入空格。"""
    return " ".join(text)


TEXT_SPACED = spaced_text(TEXT)


def make_ocr(
    text: str = "",
    *,
    words: tuple[tuple[str, tuple[int, int, int, int]], ...] = (),
    lines: tuple[tuple[str, tuple[int, int, int, int]], ...] = (),
) -> OcrResult:
    """构造可用 OCR 结果；lines 可指定每行文本与 bbox，words 指定词级 bbox。"""
    if lines:
        line_objects = tuple(
            OcrLine(
                text=line_text,
                bbox=OcrBBox(*line_bbox),
                words=tuple(
                    OcrWord(word_text, OcrBBox(*word_bbox))
                    for word_text, word_bbox in words
                ),
            )
            for line_text, line_bbox in lines
        )
        words_objects = tuple(
            OcrWord(word_text, OcrBBox(*word_bbox)) for word_text, word_bbox in words
        )
    else:
        line_objects = tuple(
            OcrLine(
                text=line_text,
                bbox=OcrBBox(100, 200 + index * 40, 500, 30),
                words=tuple(
                    OcrWord(word_text, OcrBBox(*word_bbox))
                    for word_text, word_bbox in words
                )
                if index == 0
                else (),
            )
            for index, line_text in enumerate(text.split("\n") if text else [])
        )
        words_objects = tuple(
            OcrWord(word_text, OcrBBox(*word_bbox)) for word_text, word_bbox in words
        )
    return OcrResult(
        available=True,
        text=text,
        lines=list(line_objects),
        words=list(words_objects),
        engine="fake",
        language="zh-Hans-CN",
    )


def editor_hint_text() -> str:
    """编辑器特征文案（编辑器是独立顶层窗口，屏幕 OCR 才能看到）。"""
    return "这一刻的想法...\n提醒谁看\n谁可以看\n公开"


def editor_only_ocr() -> OcrResult:
    return make_ocr(editor_hint_text())


def paste_ocr() -> OcrResult:
    # 屏幕捕获同时包含编辑器与右键菜单：一次 OCR 就能确认编辑器已打开并定位“粘贴”。
    return make_ocr(
        editor_hint_text() + "\n粘 贴",
        words=(("粘 贴", (500, 240, 60, 24)),),
    )


def token_ocr(token: str, bbox: tuple[int, int, int, int]) -> OcrResult:
    return make_ocr(token, words=((token, bbox),))


class FakeOcr(OcrProvider):
    def __init__(self, responses=None, *, available: bool = True, reason: str = "测试 OCR 不可用") -> None:
        self.responses = list(responses or [])
        self._available = available
        self.reason = reason
        self.calls: list[str] = []

    @property
    def available(self) -> bool:
        return self._available

    @property
    def unavailable_reason(self) -> str:
        return self.reason

    def recognize(self, image_path: str) -> OcrResult:
        self.calls.append(image_path)
        if not self._available:
            return OcrResult.unavailable(self.reason)
        if not self.responses:
            return OcrResult.unavailable("测试脚本未配置 OCR 响应")
        return self.responses.pop(0)


class FakeInput(InputController):
    def __init__(self, *, available: bool = True) -> None:
        self._available = available
        self.events: list[tuple] = []

    @property
    def available(self) -> bool:
        return self._available

    def focus_window(self, hwnd: int, *, minimized: bool = False) -> None:
        self.events.append(("focus", hwnd, minimized))

    def normalize_window(self, hwnd, width, height):
        self.events.append(('normalize',hwnd,width,height))
        return {'physicalSize':[width,height],'dpiScale':1.0,'workArea':[-10000,-10000,10000,10000],
            'logicalSize':[width,height],'rect':[40,40,width,height]}

    def move(self, x: int, y: int) -> None:
        self.events.append(("move", x, y))

    def click(self, x: int, y: int) -> None:
        self.events.append(("click", x, y))

    def right_click(self, x: int, y: int) -> None:
        self.events.append(("right_click", x, y))

    def long_press(self, x: int, y: int, duration_ms: int) -> None:
        self.events.append(("long_press", x, y, duration_ms))

    def clicks(self) -> list[tuple[int, int]]:
        return [(event[1], event[2]) for event in self.events if event[0] == "click"]

    def count(self, kind: str) -> int:
        return sum(1 for event in self.events if event[0] == kind)


class FakeClipboard(ClipboardController):
    def __init__(self, *, ok: bool = True) -> None:
        self.ok = ok
        self.sets: list[str] = []
        self.clears = 0

    def set_text(self, text: str) -> bool:
        self.sets.append(text)
        return self.ok

    def clear(self) -> None:
        self.clears += 1


class FakeScreen:
    def __init__(
        self,
        rgb_frames=None,
        *,
        width: int = 1200,
        height: int = 900,
        fail_rgb_times: int = 0,
    ) -> None:
        self.frames = list(rgb_frames or [])
        self.width = width
        self.height = height
        self.fail_rgb_times = fail_rgb_times
        self.rgb_calls = 0
        self.png_calls: list[str] = []
        # OCR 截图与按钮检测共用 capture_rgb；只在显式 arm 后消费脚本帧，
        # 避免 prepare 阶段的 OCR 截图把发布按钮帧提前用掉。
        self.armed = bool(rgb_frames)

    def arm(self, *frames) -> None:
        self.frames = list(frames)
        self.armed = True

    def capture_rgb(self):
        self.rgb_calls += 1
        if self.fail_rgb_times > 0:
            self.fail_rgb_times -= 1
            raise ExecutorError("WINDOW_NOT_FOUND", "注入的截图失败")
        if self.armed and self.frames:
            return self.frames.pop(0)
        return self.width, self.height, make_rows(self.width, self.height)

    def capture_png(self, dest: str) -> str:
        self.png_calls.append(dest)
        path = pathlib.Path(dest)
        path.parent.mkdir(parents=True, exist_ok=True)
        path.write_bytes(solid_png(3, 3, (10, 20, 30)))
        return str(path)


def main_window(*, visible: bool = True, minimized: bool = False, rect=(40, 40, 1240, 940)) -> WindowInfo:
    return WindowInfo(
        hwnd=101,
        title="微信",
        class_name="Qt51514QWindowIcon",
        process_id=900,
        process_name="Weixin.exe",
        rect=rect,
        visible=visible,
        minimized=minimized,
        dpi_scale=1.0,
    )


def login_window() -> WindowInfo:
    return WindowInfo(
        hwnd=202,
        title="微信登录",
        class_name="WeChatLoginWndForPC",
        process_id=900,
        process_name="Weixin.exe",
        rect=(200, 200, 900, 800),
        visible=True,
        minimized=False,
        dpi_scale=1.0,
    )


def make_locator(*, logged_in: bool = True, running: bool = True, version: str = "4.1.10.27") -> WindowLocator:
    windows: list[WindowInfo] = [main_window()] if running and logged_in else []
    if running and not logged_in:
        windows = [login_window()]
    processes = [ProcessInfo(pid=900, name="Weixin.exe")] if running else []
    installation = WechatInstallation(
        installed=running,
        exe_path=r"C:\fake\Weixin\Weixin.exe" if running else None,
        version=version if running else None,
    )
    return WindowLocator(
        windows=windows,
        processes=processes,
        installation=installation,
        interactive=True,
        locked=False,
    )


def make_config(tmp: pathlib.Path, **overrides) -> ExecutorConfig:
    values: dict = dict(
        token="t" * 32,
        log_file=None,
        screenshot_dir=str(tmp / "screenshots"),
        asset_roots=(str(tmp / "assets"),),
        driver="geometry",
        mode="APPROVAL_REQUIRED",
        allow_publish=True,
        geometry_allow_publish=True,
        expected_account_id="wxid_test",
        trusted_account_source="wechatagent",
        supported_versions=("4.1.10.27",),
        max_publish_click_retries=1,
        retry_backoff_seconds=0.0,
        max_prepare_attempts=3,
        geometry_long_press_ms=900,
        geometry_wait_after_click=0.2,
        status_timeout=2.0,
        prepare_timeout=2.0,
        click_timeout=2.0,
        verify_timeout=2.0,
        screenshot_timeout=2.0,
    )
    values.update(overrides)
    config = ExecutorConfig(**values)
    (tmp / "assets").mkdir(parents=True, exist_ok=True)
    (tmp / "screenshots").mkdir(parents=True, exist_ok=True)
    return config


class GeometryHarness:
    """组装一个全注入的 GeometryWechatDriver。"""

    def __init__(
        self,
        tmp: pathlib.Path,
        *,
        ocr_responses=None,
        ocr_available: bool = True,
        frames=None,
        admin: bool = True,
        config_overrides: dict | None = None,
        locator: WindowLocator | None = None,
        clipboard_ok: bool = True,
        fail_rgb_times: int = 0,
        input_available: bool = True,
    ) -> None:
        self.tmp = tmp
        self.config = make_config(tmp, **(config_overrides or {}))
        self.ocr = FakeOcr(ocr_responses, available=ocr_available)
        self.screen = FakeScreen(frames, fail_rgb_times=fail_rgb_times)
        self.input = FakeInput(available=input_available)
        self.clipboard = FakeClipboard(ok=clipboard_ok)
        self.sleeps: list[float] = []
        self.driver = GeometryWechatDriver(
            self.config,
            locator=locator or make_locator(),
            ocr=self.ocr,
            input_controller=self.input,
            clipboard=self.clipboard,
            capture_rgb=self.screen.capture_rgb,
            capture_png=self.screen.capture_png,
            admin_check=lambda: admin,
            sleep_fn=self.sleeps.append,
        )

    def open_and_fill(self, text: str = TEXT) -> None:
        """执行打开编辑器 + 填字，要求 ocr_responses 已按顺序准备好。"""
        self.driver.open_moments_editor()
        self.driver.fill_text(text)

    def arm_frames(self, *frames) -> None:
        """在准备完成后为 publish 按钮检测装载截图帧。"""
        self.screen.arm(*frames)


class GeometryTestBase(unittest.TestCase):
    def make_harness(self, **kwargs) -> GeometryHarness:
        tmp = pathlib.Path(tempfile.mkdtemp(prefix="dsh-geometry-test-"))
        self.addCleanup(shutil.rmtree, tmp, ignore_errors=True)
        return GeometryHarness(tmp, **kwargs)

    def empty_ocr(self) -> OcrResult:
        return make_ocr("")


def button_frame():
    return 1200, 900, make_rows(1200, 900, [(426, 654, 594, 697)])


def no_button_frame():
    return 1200, 900, make_rows(1200, 900)


def publish_frames(iterations: int = 1, *, last_state: str = "closed"):
    """构造点击循环所需的截图帧：每轮 OCR 前/按钮检测/OCR 后/状态检测。"""
    frames = []
    for index in range(iterations):
        frames.extend([no_button_frame(), button_frame(), no_button_frame()])
        frames.append(no_button_frame() if (index == iterations - 1 and last_state == "closed") else button_frame())
    return frames
