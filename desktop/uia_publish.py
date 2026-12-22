from __future__ import annotations

import os
import time
from typing import Any
from .config import ExecutorError, Verification, normalize_text, utc_now_iso
from .driver_protocol import PublishAttemptError
from .uia_controls import (
    _PUBLISH_BUTTON_AUTO_IDS,
    _PUBLISH_BUTTON_NAMES,
    _deadline,
    _limit_notes,
    _remaining,
)


class UiaPublish:
    # -- 截图 -------------------------------------------------------------
    def screenshot(self, dest_path: str, timeout: float | None = None) -> str:
        self._require_uia()
        if self._editor is None:
            raise ExecutorError("WINDOW_NOT_FOUND", "朋友圈编辑窗口未打开，无法截图")
        try:
            hwnd = int(self._editor.handle)
        except Exception as exc:
            raise ExecutorError("WINDOW_NOT_FOUND", "无法获取编辑窗口句柄，截图失败") from exc
        return self._locator.capture_window_png(
            hwnd,
            dest_path,
            timeout=timeout if timeout is not None else self._config.screenshot_timeout,
        )

    # -- 点击发表 ---------------------------------------------------------
    def click_publish(self, timeout: float | None = None) -> None:
        self._require_uia()
        if self._submitted:
            raise ExecutorError("ALREADY_SUBMITTED", "本次执行已经点击过发表，禁止重复点击")
        if self._editor is None:
            raise ExecutorError("WINDOW_NOT_FOUND", "朋友圈编辑窗口未打开，已停止操作")
        button = self._find_descendant(self._editor, names=_PUBLISH_BUTTON_NAMES, auto_ids=_PUBLISH_BUTTON_AUTO_IDS, control_types=("Button",))
        if button is None:
            raise ExecutorError("WINDOW_NOT_FOUND", "未找到“发表”按钮，已停止操作")
        try:
            if hasattr(button, "is_enabled") and not button.is_enabled():
                raise ExecutorError("WINDOW_BLOCKED", "“发表”按钮不可用，已停止操作")
        except ExecutorError:
            raise
        except Exception:
            pass
        try:
            button.click_input()
        except Exception as exc:
            # 点击动作可能已经送达客户端：按“可能已发表”处理，返回 UNCERTAIN 禁止重试。
            raise PublishAttemptError(
                "UNCERTAIN",
                "点击“发表”后等待界面响应失败，无法确认是否已发布",
                may_have_submitted=True,
            ) from exc
        self._submitted = True

    # -- 核验 -------------------------------------------------------------
    def verify_published(
        self,
        expected_text: str,
        expected_image_count: int,
        *,
        evidence_path: str | None = None,
        timeout: float | None = None,
    ) -> Verification:
        self._require_uia()
        deadline = _deadline(timeout if timeout is not None else self._config.verify_timeout)
        notes: list[str] = []
        visible_text: str | None = None
        image_count: int | None = None
        verified = False
        try:
            window = self._wait_window_by_title(("朋友圈", "Moments"), deadline)
            if window is None:
                notes.append("点击发表后未找到朋友圈窗口")
            else:
                matched = self._find_published_item(window, expected_text, deadline)
                if matched is not None:
                    visible_text, image_count = matched
                    verified = normalize_text(visible_text) == normalize_text(expected_text)
                    if not verified:
                        notes.append("朋友圈列表中的正文与预期不一致")
                    if image_count != expected_image_count:
                        notes.append(f"朋友圈图片数量 {image_count} 与预期 {expected_image_count} 不一致")
                        verified = False
                else:
                    notes.append("未能在朋友圈列表中找到与预期正文匹配的内容")
        except Exception as exc:
            notes.append(f"核验过程异常：{type(exc).__name__}")
            verified = False

        evidence: str | None = None
        if evidence_path:
            try:
                window_hwnd = None
                if self._app is not None:
                    for candidate in self._app.windows():
                        try:
                            if "朋友圈" in (candidate.window_text() or ""):
                                window_hwnd = int(candidate.handle)
                                break
                        except Exception:
                            continue
                if window_hwnd is None and self._window is not None:
                    window_hwnd = self._window.hwnd
                if window_hwnd is not None:
                    evidence = self._locator.capture_window_png(window_hwnd, evidence_path)
            except Exception as exc:
                notes.append(f"证据截图失败：{type(exc).__name__}")
        if evidence is None and evidence_path and os.path.isfile(evidence_path):
            evidence = evidence_path
        return Verification(
            verified=verified,
            method="uia-list-readback",
            published_at=utc_now_iso() if verified else None,
            visible_text=visible_text,
            image_count=image_count,
            evidence_path=evidence,
            notes=_limit_notes(notes),
        )

    def _find_published_item(self, window: Any, expected_text: str, deadline: float) -> tuple[str, int] | None:
        target = normalize_text(expected_text)
        while _remaining(deadline) > 0:
            try:
                for item in window.descendants(control_type="ListItem"):
                    try:
                        texts = [control.window_text() for control in item.descendants(control_type="Text")]
                    except Exception:
                        continue
                    for value in texts:
                        if normalize_text(value) == target:
                            try:
                                images = item.descendants(control_type="Image")
                            except Exception:
                                images = []
                            return value, len(images)
            except Exception:
                pass
            time.sleep(0.3)
        return None
