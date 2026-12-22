from __future__ import annotations

from .adaptive_locator import locate_controls
from .config import ExecutorError
from .geometry_profile import _PROFILE_SIZES, _STANDARD_WINDOW_SIZE
from .wechat4_geometry import WeChat4Geometry, WindowRect
from .window_locator import foreground_window, window_process_id


class GeometryWindow:
    def _focus_window(self) -> None:
        if self._window is None:
            raise ExecutorError("WINDOW_NOT_FOUND", "微信窗口未定位，已停止操作")
        self._input.focus_window(self._window.hwnd, minimized=bool(self._window.minimized))
        self._sleep(0.2)
        self._refresh_window_geometry()

    def _refresh_window_geometry(self) -> None:
        if self._quiet is not None:
            window = self._quiet.current()
        else:
            window = self._locator.find_main_window(self._config.wechat_exe_names,
                self._config.wechat_window_titles, self._config.wechat_window_classes)
        if window is None or window.rect is None:
            raise ExecutorError("WINDOW_NOT_FOUND", "当前微信窗口已变化，请重新识别")
        self._window = window
        self._set_geometry(window)

    def _set_geometry(self, window):
        left,top,right,bottom = window.rect
        width, height = right-left, bottom-top
        # profile 坐标是物理像素：尺寸精确匹配已知 profile 时按 1:1 映射。
        profile = next(
            (size for size in _PROFILE_SIZES if abs(width - size[0]) <= 1 and abs(height - size[1]) <= 1),
            None,
        )
        if profile is None and self._quiet is None:
            self._logger.warning(
                "微信窗口 %sx%s 不匹配任何已验证 profile %s；使用最近 profile 比例缩放（点击前仍做像素复核）",
                width,
                height,
                list(_PROFILE_SIZES),
            )
        self._geometry = WeChat4Geometry(WindowRect(left, top, width, height), profile=profile)

    def _normalize_window(self):
        if not self._config.geometry_normalize_window or self._quiet is not None:
            self._normalization = None
            return
        self._normalization = None
        if self._window is None:
            raise ExecutorError("WINDOW_NOT_FOUND", "微信窗口未定位，已停止操作")
        plan = self._input.normalize_window(self._window.hwnd, *_STANDARD_WINDOW_SIZE)
        self._sleep(.3)
        expected = plan['physicalSize']
        matches = 0
        actual = [0, 0]
        for _ in range(8):
            self._refresh_window_geometry()
            actual = [self._window.width, self._window.height]
            if all(abs(a-b) <= 1 for a, b in zip(actual, expected)):
                matches += 1
                if matches >= 2:
                    break
            else:
                matches = 0
            self._sleep(.1)
        if matches < 2:
            raise ExecutorError(
                "WINDOW_BLOCKED",
                f"窗口尺寸调整未生效：期望 {expected} 物理像素，实际 {actual}；已停止操作",
            )
        l,t,r,b = self._window.rect
        wl,wt,wr,wb = plan['workArea']
        if l < wl or t < wt or r > wr or b > wb:
            raise ExecutorError("WINDOW_BLOCKED", "调整后的微信窗口超出显示器可用区域，已停止操作")
        self._normalization = {**plan, 'actualRect': list(self._window.rect), 'verified': True}
        self._logger.info(
            "微信窗口已统一为物理像素：%sx%s（dpi=%s，进程 DPI 感知=%s）",
            actual[0],
            actual[1],
            plan.get('dpiScale'),
            self._dpi_awareness,
        )

    def _assert_normalized_session(self):
        if self._normalization is not None and list(self._window.rect) != self._normalization['actualRect']:
            raise ExecutorError("WINDOW_BLOCKED", "准备后的微信窗口位置或尺寸已变化，请重新准备；未继续输入或发表")

    def _assert_window_unchanged(self, rect, hwnd) -> None:
        self._refresh_window_geometry()
        if self._window.rect != rect or self._window.hwnd != hwnd:
            raise ExecutorError("WINDOW_BLOCKED", "识别期间微信窗口位置或大小改变，已停止点击，请重新准备")

    def _assert_foreground(self) -> None:
        """屏幕捕获前确认前台输入焦点属于微信进程（编辑器/菜单是独立顶层窗口）。"""
        if self._quiet is not None:
            self._quiet.current()
        if self._capture_rgb_fn is not None:
            # 单元测试注入的截图源不代表真实屏幕，不做前台校验。
            return
        if self._window is None:
            raise ExecutorError("WINDOW_NOT_FOUND", "微信窗口未定位，已停止操作")
        if self._config.geometry_background_input:
            self._input.assert_ready()
            return
        handle = foreground_window()
        if handle and window_process_id(handle) == int(self._window.process_id):
            return
        raise ExecutorError(
            "WINDOW_BLOCKED",
            "微信窗口不在前台（用户可能切换了窗口），已停止屏幕捕获与后续输入；未点击发表",
        )

    def inspect_controls(self) -> dict:
        """Capture current window only; never focus, type, navigate or click."""
        if self._config.geometry_quiet_mode and not self._quiet_scope:
            with self.execution_session():
                return self.inspect_controls()
        self._require_geometry_ready(require_admin=False)
        rect, hwnd = self._window.rect, self._window.hwnd
        width, height, rows = self._capture_rgb()
        captured = self._ocr_for_frame(width, height, rows)
        targets = locate_controls(captured, width, height, rows)
        self._assert_window_unchanged(rect,hwnd)
        for target in targets.values():
            target["screenX"], target["screenY"] = self._bitmap_to_screen(target["x"], target["y"], width, height)
        return {"supported": True, "windowSize": [self._geometry.window.width, self._geometry.window.height],
            "normalizationEnabled":self._config.geometry_normalize_window,"standardWindowSize":list(_STANDARD_WINDOW_SIZE),
            "windowNormalizeMode": "physical-pixels",
            "lastNormalization":self._normalization,
            "bitmapSize": [width, height], "dpiScale": self._window.dpi_scale,
            "processDpiAwareness": self._dpi_awareness, "targets": targets,
            "missing": [name for name in ("discover", "moments_entry", "camera", "publish", "cancel", "paste") if name not in targets],
            "message": "后台截图识别已启用，覆盖主窗口内相交的编辑器和菜单；仅识别，不执行点击。" if self._config.geometry_background_capture else "当前使用旧版主窗口截图诊断，不包含独立编辑器或菜单。"}

    def _click_named(self, name: str) -> None:
        """点击几何 profile 中的命名点位（窗口内坐标 -> 屏幕坐标）。"""
        if self._geometry is None:
            raise ExecutorError("WINDOW_NOT_FOUND", "微信窗口未定位，已停止操作")
        if self._quiet is not None and name == 'discover':
            from .discover_glyph import find_discover
            rect, hwnd = self._window.rect, self._window.hwnd
            frame = self._capture_rgb()
            controls = locate_controls(self._ocr_for_frame(*frame), *frame)
            self._assert_window_unchanged(rect, hwnd)
            if 'moments_entry' in controls:
                return  # Discovery is already open; do not toggle it closed.
            target = find_discover(*frame)
            if target is None:
                raise ExecutorError('WINDOW_NOT_FOUND', '未识别到唯一发现图标，未点击')
            self._input.click(*self._bitmap_to_screen(target['x'], target['y'], *frame[:2]))
            return
        if name in ("discover", "moments_entry") and (not self._verified_layout() or
                (self._quiet is not None and name == "moments_entry")):
            width, height, rows = self._capture_rgb()
            rect, hwnd = self._window.rect, self._window.hwnd
            targets = locate_controls(self._ocr_for_frame(width,height,rows),width,height,rows)
            if name in targets:
                target = targets[name]
                self._assert_window_unchanged(rect,hwnd)
                self._input.click(*self._bitmap_to_screen(target["x"],target["y"],width,height))
                return
            raise ExecutorError("WINDOW_NOT_FOUND", "当前尺寸未识别到唯一导航按钮，已停止猜测位置")
        point = self._geometry.screen_point(name)
        self._input.click(point.x, point.y)

    def _verified_layout(self) -> bool:
        """窗口物理像素尺寸是否精确匹配已知 profile（profile 坐标即物理像素）。"""
        # Main-window profiles must never be reused for a separate SNS canvas.
        if self._quiet is not None and self._window.hwnd != self._quiet.main.hwnd:
            return False
        return any(
            abs(self._window.width - size[0]) <= 1 and abs(self._window.height - size[1]) <= 1
            for size in _PROFILE_SIZES
        )

    def _camera_screen_point(self):
        if self._quiet is not None:
            from .quiet_canvas import recognize
            frame = self._capture_rgb()
            camera = recognize(self, frame)['camera']
            return self._bitmap_to_screen(camera['x'], camera['y'], *frame[:2])
        if self._verified_layout():
            point = self._geometry.screen_point("camera")
            return point.x, point.y
        rect, hwnd = self._window.rect, self._window.hwnd
        width,height,rows = self._capture_rgb()
        target = locate_controls(self._ocr_for_frame(width,height,rows),width,height,rows).get("camera")
        if target is None:
            raise ExecutorError("WINDOW_NOT_FOUND", "当前窗口未识别相机入口；无文字图标需验证布局，不使用比例猜测")
        self._assert_window_unchanged(rect,hwnd)
        return self._bitmap_to_screen(target["x"],target["y"],width,height)

    def _sleep(self, seconds: float) -> None:
        self._check_cancel()
        if self._quiet is not None:
            self._quiet.check()
        if seconds > 0:
            self._sleep_fn(seconds)
