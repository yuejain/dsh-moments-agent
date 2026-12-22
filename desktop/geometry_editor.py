from __future__ import annotations

from typing import Sequence
from .adaptive_locator import locate_controls
from .config import ExecutorError
from .executor_protocol import SUBMIT_MODES
from .geometry_profile import (
    _EDITOR_WAIT,
    _MENU_WAIT,
    _MOMENTS_WAIT,
    _NAV_WAIT,
    _PASTE_WAIT,
    _RETRYABLE_PREPARE_CODES,
)
from .ocr import contains_expected_text_fuzzy, locate_token, normalize_ocr_text


class GeometryEditor:
    def open_editor_for_assets(self, asset_paths, timeout=None):
        if asset_paths and self._config.geometry_quiet_mode:
            self.open_moments_editor(timeout, asset_paths=asset_paths)
            return ()
        return super().open_editor_for_assets(asset_paths, timeout)

    def open_moments_editor(self, timeout: float | None = None, *, asset_paths=()) -> None:
        """导航「发现→朋友圈」并长按相机，打开纯文字编辑器；不点击发表。"""
        if self._config.geometry_quiet_mode:
            self._editor_open = False
        self._require_geometry_ready()
        # 新一轮编辑会话：允许同一执行器进程在后续 attempt 再次点击发表，
        # 同时清除上一次取消请求；真正的发布权限仍由 server/审批门禁校验。
        self._submitted = False
        self._quiet_assets = tuple(asset_paths)
        self._editor_text = ""
        self._editor_open = False
        self._cancel_requested = False
        attempts = 1 if self._config.geometry_quiet_mode else int(getattr(self._config, "max_prepare_attempts", 3))
        last_error: ExecutorError | None = None
        for attempt in range(1, attempts + 1):
            self._check_cancel()
            try:
                self._focus_window()
                self._normalize_window()
                assert self._geometry is not None
                existing = self._quiet.moments() if self._quiet is not None else None
                embedded_ready = False
                if self._quiet is not None and existing is None:
                    from .quiet_canvas import recognize
                    try:
                        embedded_ready = recognize(self)['kind'] == 'embedded'
                    except ExecutorError as exc:
                        if exc.code != 'WINDOW_NOT_FOUND':
                            raise
                if existing is None and not embedded_ready:
                    self._click_named("discover")
                    self._sleep(_NAV_WAIT)
                    self._click_named("moments_entry")
                if self._quiet is not None:
                    from .quiet_canvas import bind
                    canvas = bind(self, existing)
                    if self._config.mode in SUBMIT_MODES:
                        if canvas['kind'] != 'independent':
                            raise ExecutorError('WINDOW_BLOCKED', '发表需要识别独立朋友圈窗口')
                        self._quiet_before_editor = normalize_ocr_text(self._capture_ocr('feed-before', screen=True).result.text)
                else:
                    self._sleep(_MOMENTS_WAIT)
                camera_x, camera_y = self._camera_screen_point()
                if self._quiet_assets:
                    from .quiet_images import choose_files
                    choose_files(self, (camera_x, camera_y), self._quiet_assets)
                else:
                    self._input.long_press(
                        camera_x,
                        camera_y,
                        int(getattr(self._config, "geometry_long_press_ms", 900)),
                    )
                self._sleep(_EDITOR_WAIT)
                try:
                    self._open_paste_menu()
                except ExecutorError as exc:
                    # 冷启动时首次导航可能落在非朋友圈页（或编辑器未及时渲染）：
                    # 在同一 attempt 内重新导航+长按一次，避免立刻消耗一整轮重试。
                    if self._quiet is not None or exc.code != "WINDOW_NOT_FOUND" or "编辑器" not in exc.message:
                        raise
                    self._logger.warning(
                        "首次屏幕 OCR 未看到编辑器（attempt=%s），重新导航并长按一次", attempt
                    )
                    self._click_named("discover")
                    self._sleep(_NAV_WAIT)
                    self._click_named("moments_entry")
                    self._sleep(_MOMENTS_WAIT)
                    camera_x, camera_y = self._camera_screen_point()
                    self._input.long_press(
                        camera_x,
                        camera_y,
                        int(getattr(self._config, "geometry_long_press_ms", 900)),
                    )
                    self._sleep(_EDITOR_WAIT)
                    self._open_paste_menu()
                self._editor_open = True
                self._logger.info("几何驱动已打开朋友圈编辑器（attempt=%s）", attempt)
                return
            except ExecutorError as exc:
                last_error = exc
                self._editor_open = False
                if exc.code not in _RETRYABLE_PREPARE_CODES or attempt >= attempts:
                    raise
                self._logger.warning(
                    "打开编辑器失败 attempt=%s code=%s message=%s，准备重试", attempt, exc.code, exc.message
                )
                self._sleep(float(getattr(self._config, "retry_backoff_seconds", 2.0)))
        if last_error is not None:
            raise last_error
        raise ExecutorError("WINDOW_NOT_FOUND", "无法打开朋友圈编辑器，已停止操作")

    def _find_paste_point(self) -> tuple[int, int] | None:
        """右键文本区并返回「粘贴」菜单项屏幕坐标；找不到返回 None。

        屏幕捕获会同时包含独立弹出的右键菜单和编辑器窗口，因此一次 OCR 就能
        同时确认“编辑器已打开”和“菜单项位置”。
        """
        captured = self._capture_ocr("paste-menu", screen=True)
        if not self._editor_visible(captured.result):
            raise ExecutorError(
                "WINDOW_NOT_FOUND",
                "右键后未在屏幕中检测到朋友圈文字编辑器（OCR 无编辑器特征），已停止操作（未点击发表）",
            )
        boxes = locate_token(captured.result, "粘贴")
        if len(boxes) == 1:
            self._logger.info("通过屏幕 OCR 定位到“粘贴”菜单项")
            return self._line_screen_point(boxes[0], captured)
        if len(boxes) > 1:
            raise ExecutorError("WINDOW_NOT_FOUND", "识别到多个“粘贴”菜单项，停止操作")
        return None

    def _open_paste_menu(self) -> None:
        """右键文本区，屏幕 OCR 找「粘贴」；优先 OCR 定位，最后才用安全 fallback。"""
        if self._quiet is not None:
            from .quiet_text import empty_editor_point
            empty_editor_point(self)
            return
        if self._geometry is None:
            raise ExecutorError("WINDOW_NOT_FOUND", "微信窗口未定位，已停止操作")
        self._assert_foreground()
        text_screen = self._geometry.screen_point("editor_text")
        if self._quiet is not None or not self._verified_layout():
            rect, hwnd = self._window.rect, self._window.hwnd
            width, height, rows = self._capture_screen_rgb()
            target = locate_controls(self._ocr_for_frame(width, height, rows), width, height, rows).get("editor_text")
            if target is None:
                raise ExecutorError("WINDOW_NOT_FOUND", "未识别到编辑框提示文字，不使用缩放坐标猜测")
            self._assert_window_unchanged(rect, hwnd)
            from .wechat4_geometry import Point
            text_screen = Point(*self._bitmap_to_screen(target["x"], target["y"], width, height))

        paste_point: tuple[int, int] | None = None
        for menu_attempt in range(1, 3):
            self._assert_foreground()
            self._input.right_click(text_screen.x, text_screen.y)
            self._sleep(_MENU_WAIT)
            paste_point = self._find_paste_point()
            if paste_point is not None:
                self._paste_point = paste_point
                return
            self._logger.warning("屏幕 OCR 未找到“粘贴”菜单项（attempt=%s）", menu_attempt)
            # 点击文本区关闭可能残留的菜单，然后重试一次右键。
            self._input.click(text_screen.x, text_screen.y)
            self._sleep(0.3)

        if not self._verified_layout():
            raise ExecutorError("WINDOW_NOT_FOUND", "未识别到唯一粘贴菜单项，停止操作")
        if self._config.geometry_background_input:
            raise ExecutorError("WINDOW_NOT_FOUND", "后台输入未找到唯一粘贴菜单项，禁止坐标回退")
        offset = getattr(self._config, "geometry_paste_fallback_offset", (40, 34))
        self._paste_point = (text_screen.x + int(offset[0]), text_screen.y + int(offset[1]))
        self._logger.warning("OCR 未找到“粘贴”，使用实测 fallback 偏移 %s（仍需读回核验）", tuple(offset))

    # -- 填写正文 ---------------------------------------------------------
    def fill_text(self, text: str, timeout: float | None = None) -> None:
        """剪贴板 + 右键粘贴，然后用屏幕 OCR 读回校验；最多 max_prepare_attempts 次。"""
        self._require_geometry_ready()
        self._assert_normalized_session()
        if self._quiet is not None:
            from .quiet_text import fill
            return fill(self, text)
        if not self._editor_open or self._paste_point is None:
            raise ExecutorError("WINDOW_NOT_FOUND", "朋友圈编辑器未打开，已停止操作")
        if not self._clipboard.set_text(text):
            raise ExecutorError("DESKTOP_UNSUPPORTED", "无法写入剪贴板，拒绝盲粘贴")
        attempts = int(getattr(self._config, "max_prepare_attempts", 3))
        try:
            for attempt in range(1, attempts + 1):
                self._check_cancel()
                self._assert_foreground()
                self._input.click(*self._paste_point)
                self._sleep(_PASTE_WAIT)
                captured = self._capture_ocr("editor-text", screen=True)
                if self._text_matches(captured.result.text, text):
                    self._editor_text = text
                    self._last_visible_text = captured.result.text
                    self._logger.info("OCR 校验粘贴成功（attempt=%s）", attempt)
                    return
                if attempt < attempts:
                    self._logger.warning("OCR 读回与预期不一致，重新打开粘贴菜单（attempt=%s）", attempt)
                    self._open_paste_menu()
                    self._sleep(float(getattr(self._config, "retry_backoff_seconds", 2.0)))
            raise ExecutorError(
                "CONTENT_CHANGED",
                "粘贴后 OCR 读回正文与预期不一致，已停止操作（未点击发表）",
            )
        finally:
            self._clipboard.clear()

    # -- 图片 / 可见范围 --------------------------------------------------
    def add_images(self, asset_paths: Sequence[str], timeout: float | None = None) -> None:
        # 几何流程只验证了纯文字发布；图片模式未测绘，禁止猜测。
        raise ExecutorError(
            "DESKTOP_UNSUPPORTED",
            "geometry 驱动仅支持纯文字朋友圈（图片模式未测绘），拒绝执行",
        )

    def supports_visibility(self, visibility: str) -> bool:
        return visibility == "PUBLIC"

    def set_visibility(self, visibility: str, timeout: float | None = None) -> None:
        if visibility != "PUBLIC":
            raise ExecutorError(
                "DESKTOP_UNSUPPORTED",
                f"geometry 驱动仅验证了公开（PUBLIC）可见范围，不支持 {visibility}",
            )
        # 纯文字编辑器默认即公开；不做无法验证的点击。
        self._logger.info("geometry 模式使用默认公开可见范围")

    # -- 读回 / 截图 ------------------------------------------------------
    def read_back(self, timeout: float | None = None) -> tuple[str, int]:
        self._require_geometry_ready()
        self._assert_normalized_session()
        if not self._editor_open:
            raise ExecutorError("WINDOW_NOT_FOUND", "朋友圈编辑器未打开，无法读回正文")
        if self._quiet is not None and getattr(self, '_quiet_assets', ()):
            from .image_grid import editor_photos
            frame = self._capture_screen_rgb()
            result = self._ocr_for_frame(*frame)
            count, _ = editor_photos(frame, result, self._quiet_assets)
            return result.text, count
        captured = self._capture_ocr("read-back", screen=True)
        if self._quiet is not None and self._editor_text:
            from .quiet_text import paragraphs_visible
            if not paragraphs_visible(captured.result, self._editor_text):
                raise ExecutorError('CONTENT_CHANGED', '正文段落布局已改变，未通过读回核验')
        self._last_visible_text = captured.result.text
        return captured.result.text, 0

    def screenshot(self, dest_path: str, timeout: float | None = None) -> str:
        self._require_geometry_ready(require_admin=False)
        return self._capture_png(dest_path, screen=True)

    def matches_expected_text(self, visible_text: str, expected_text: str) -> bool:
        return self._text_matches(visible_text, expected_text)

    def matches_verified_text(self, visible_text: str, expected_text: str) -> bool:
        # 朋友圈信息流可能只显示正文的一部分，核验允许任意一个长片段匹配。
        return contains_expected_text_fuzzy(visible_text, expected_text, mode="any")

    @staticmethod
    def _text_matches(visible_text: str, expected_text: str) -> bool:
        # OCR 对中文可能有个别字符误识别，用行级相似度而不是整段精确相等。
        return contains_expected_text_fuzzy(visible_text, expected_text, mode="all")
