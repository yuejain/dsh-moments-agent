from __future__ import annotations

from .adaptive_locator import locate_controls
from .config import (
    ExecutorError,
    Verification,
    ensure_directory_under,
    resolve_under,
    utc_now_iso,
)
from .ocr import contains_expected_text_fuzzy, find_error_toast, normalize_ocr_text
from .wechat4_geometry import detect_publish_button_rgb
from .wechat_driver import PublishAttemptError


class GeometryPublish:
    # -- 点击发表（含有限重试） -------------------------------------------
    def click_publish(self, timeout: float | None = None) -> None:
        """OCR 复核正文 + 像素检测绿色按钮后点击；有限重试，无法确认即 uncertain。"""
        self._require_geometry_ready()
        self._assert_normalized_session()
        # 双保险：不绕过 effective_allow_publish；几何模式还需要 geometry_allow_publish。
        if not self._geometry_publish_allowed():
            raise ExecutorError(
                "PUBLISH_MODE_DISABLED",
                "几何驱动未开启发表权限（需要 --geometry-allow-publish + --allow-publish + 第二/第三档），未点击发表",
            )
        if not self._editor_open:
            raise ExecutorError("WINDOW_NOT_FOUND", "朋友圈编辑器未打开，禁止点击发表")
        if self._submitted:
            raise ExecutorError("ALREADY_SUBMITTED", "本次执行已经点击过发表，禁止重复点击")
        expected = self._editor_text
        if not expected:
            raise ExecutorError("WINDOW_NOT_FOUND", "尚未通过 OCR 读回编辑器正文，禁止点击发表")
        max_retries = 0 if self._config.geometry_background_input else int(getattr(self._config, "max_publish_click_retries", 1))
        retries_used = 0
        while True:
            self._check_cancel()
            self._assert_foreground()
            before = self._capture_ocr("before-click", screen=True)
            toast = find_error_toast(before.result)
            if toast:
                if self._submitted:
                    raise PublishAttemptError(
                        "UNCERTAIN",
                        f"点击后检测到发送失败提示“{toast}”，无法确认是否已发布，已停止重试",
                        may_have_submitted=True,
                    )
                raise ExecutorError("WINDOW_BLOCKED", f"编辑器检测到“{toast}”提示，未点击发表")
            if not contains_expected_text_fuzzy(before.result.text, expected, mode="all"):
                raise ExecutorError("CONTENT_CHANGED", "编辑窗口 OCR 正文与预期不一致，未点击发表")
            if self._quiet is not None:
                from .quiet_text import paragraphs_visible
                if not paragraphs_visible(before.result, expected):
                    raise ExecutorError('CONTENT_CHANGED', '正文段落布局未通过核验，未点击发表')

            rect, hwnd = self._window.rect, self._window.hwnd
            width, height, rows = self._capture_screen_rgb()
            targets = {}
            if not self._verified_layout():
                frame_ocr = self._ocr_for_frame(width,height,rows)
                if not contains_expected_text_fuzzy(frame_ocr.text,expected,mode='all'):
                    raise ExecutorError("CONTENT_CHANGED", "当前按钮截图的正文已改变，未点击发表")
                targets = locate_controls(frame_ocr,width,height,rows)
                if self._quiet is not None:
                    from .quiet_publish import confirm_editor
                    confirm_editor(frame_ocr, (width, height, rows), targets, expected,
                                   getattr(self, '_quiet_assets', ()))
                    baseline = getattr(self, '_quiet_before_editor', '')
                    if not baseline or normalize_ocr_text(expected).replace('\n', '') in baseline.replace('\n', ''):
                        raise ExecutorError('CONTENT_CHANGED', '发表前列表已含同文或缺少基线，无法区分新动态')
            target = targets.get("publish")
            point = detect_publish_button_rgb(width, height, rows) if self._verified_layout() else None
            if target is not None:
                from .wechat4_geometry import Point
                point = Point(target["x"],target["y"])
            if point is None:
                if self._submitted:
                    raise PublishAttemptError(
                        "UNCERTAIN",
                        "点击后未检测到绿色“发表”按钮，无法确认结果，已停止重试",
                        may_have_submitted=True,
                    )
                raise ExecutorError("WINDOW_NOT_FOUND", "未检测到绿色“发表”按钮，禁止点击（不盲点）")
            screen_point = self._bitmap_to_screen(point.x, point.y, width, height)
            self._assert_window_unchanged(rect,hwnd)
            self._assert_foreground()
            # A queued mouse-up may submit even if the subsequent focus check fails.
            self._submitted = True
            try:
                self._input.click(screen_point[0], screen_point[1])
            except Exception as exc:
                raise PublishAttemptError("UNCERTAIN", "发表输入结果无法确认，禁止自动重试", may_have_submitted=True) from exc
            self._logger.info("已点击绿色发表按钮（retry=%s）", retries_used)
            self._sleep(float(getattr(self._config, "geometry_wait_after_click", 1.5)))

            state = self._inspect_after_click()
            if state == "closed":
                return
            if state == "toast":
                raise PublishAttemptError(
                    "UNCERTAIN",
                    "点击发表后检测到发送失败提示，无法确认是否已发布，已停止重试（禁止二次点击）",
                    may_have_submitted=True,
                )
            if state == "unknown":
                raise PublishAttemptError(
                    "UNCERTAIN",
                    "点击发表后无法确认编辑器状态，已停止重试（禁止二次点击）",
                    may_have_submitted=True,
                )
            # state == "editor_open"：仅当编辑器仍打开且按钮仍存在才允许有限重试。
            if retries_used >= max_retries:
                raise PublishAttemptError(
                    "UNCERTAIN",
                    "点击发表后编辑器仍在且按钮仍存在，已达重试上限，已停止（禁止继续点击）",
                    may_have_submitted=True,
                )
            retries_used += 1
            self._logger.warning("发表点击后编辑器仍打开，进行第 %s 次有限重试", retries_used)
            self._sleep(float(getattr(self._config, "retry_backoff_seconds", 2.0)))

    def _inspect_after_click(self) -> str:
        """返回 closed / toast / editor_open / unknown；任何异常都视为 unknown。"""
        try:
            captured = self._capture_ocr("after-click", screen=True)
        except ExecutorError as exc:
            self._logger.warning("点击后 OCR 状态检查失败：%s", exc.code)
            return "unknown"
        toast = find_error_toast(captured.result)
        if toast:
            return "toast"
        try:
            width, height, rows = self._capture_screen_rgb()
        except ExecutorError:
            return "unknown"
        if detect_publish_button_rgb(width, height, rows) is not None:
            return "editor_open"
        return "closed"

    # -- 发布后核验 -------------------------------------------------------
    def verify_published(
        self,
        expected_text: str,
        expected_image_count: int,
        *,
        evidence_path: str | None = None,
        timeout: float | None = None,
    ) -> Verification:
        method = "geometry-ocr"
        paths = getattr(self, '_quiet_assets', ()) if self._config.geometry_quiet_mode else ()
        if expected_image_count != len(paths):
            return Verification(
                verified=False,
                method=method,
                notes=["geometry 模式仅支持纯文字朋友圈，图片数量应为 0"],
            )
        evidence = self._save_evidence(evidence_path)
        try:
            captured = self._capture_ocr("feed", screen=True)
        except ExecutorError as exc:
            return Verification(
                verified=False,
                method=method,
                evidence_path=evidence,
                notes=[f"发布后核验失败（{exc.code}）：{exc.message}"],
            )
        toast = find_error_toast(captured.result)
        if toast:
            return Verification(
                verified=False,
                method=method,
                visible_text=captured.result.text[:500],
                image_count=0,
                evidence_path=evidence,
                notes=[f"检测到发送失败提示“{toast}”，无法确认发布成功"],
            )
        if self._config.geometry_quiet_mode:
            from .quiet_publish import new_feed_text
            matched_feed = new_feed_text(self, captured.result, expected_text)
            if matched_feed and paths:
                from .image_grid import feed_photos
                frame = self._capture_screen_rgb()
                matched_feed = feed_photos(frame, self._ocr_for_frame(*frame), expected_text, paths)
        else:
            matched_feed = contains_expected_text_fuzzy(captured.result.text, expected_text, mode="any")
        if matched_feed:
            matched = self._matched_visible(captured.result.text, expected_text)
            return Verification(
                verified=True,
                method=method,
                published_at=utc_now_iso(),
                visible_text=matched or expected_text,
                image_count=len(paths),
                evidence_path=evidence,
                notes=["朋友圈列表已回读审批正文及配图"],
            )
        return Verification(
            verified=False,
            method=method,
            visible_text=captured.result.text[:500],
            image_count=0,
            evidence_path=evidence,
            notes=["无法在朋友圈 OCR 中匹配到预期正文，返回 uncertain"],
        )

    def _matched_visible(self, visible_text: str, expected_text: str) -> str:
        expected = normalize_ocr_text(expected_text)
        fragments = [line for line in expected.split("\n") if len(line) >= 8] or ([expected] if expected else [])
        visible_lines = normalize_ocr_text(visible_text).split("\n")
        matched = [
            line
            for line in visible_lines
            if any(fragment and fragment in line for fragment in fragments)
        ]
        return "\n".join(matched)[:500]

    def _save_evidence(self, evidence_path: str | None) -> str | None:
        if not evidence_path:
            return None
        try:
            ensure_directory_under((self._screenshot_dir,), self._screenshot_dir)
            saved = self._capture_png(evidence_path, screen=True)
            return resolve_under((self._screenshot_dir,), saved, must_exist_file=True)
        except (ExecutorError, OSError, ValueError) as exc:
            self._logger.warning("发布证据截图失败：%s", type(exc).__name__)
            return None
