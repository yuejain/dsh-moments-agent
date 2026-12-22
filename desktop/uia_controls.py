from __future__ import annotations

import logging
import time
from typing import Any, Iterable
from .window_locator import WindowInfo


_LOGGER = logging.getLogger("dsh_moments.desktop.driver")


# 允许的界面控件定位候选（名称/AutomationId）。真实控件树尚未验证，因此这里
# 保留多组候选；找不到时立即失败，不做盲目连续点击。
_MOMENTS_ENTRY_NAMES = ("朋友圈", "发现", "Moments")
_MOMENTS_ENTRY_AUTO_IDS = ("MainWnd_Moments", "moments_entry")
_PUBLISH_BUTTON_NAMES = ("发表", "发布", "Publish")
_PUBLISH_BUTTON_AUTO_IDS = ("publish_button", "PublishButton")
_EDITOR_TEXT_CONTROL_TYPES = ("Edit", "Document")
_ADD_IMAGE_NAMES = ("图片", "添加图片", "图片和视频")
_VISIBILITY_ENTRY_NAMES = ("谁可以看", "可见范围", "谁可以看？")
_VISIBILITY_DONE_NAMES = ("完成", "确定")
_IMAGE_LIST_CONTROL_TYPES = ("List", "ListBox")
_LOGIN_CLASS_NAMES = {"wechatloginwndforpc", "wechatlogindlgforpc", "weixinloginwnd"}


def _deadline(timeout: float | None) -> float:
    seconds = 5.0 if timeout is None else max(0.05, float(timeout))
    return time.monotonic() + seconds


def _remaining(deadline: float) -> float:
    return deadline - time.monotonic()


def _limit_notes(notes: Iterable[str]) -> list[str]:
    result: list[str] = []
    for note in notes:
        if note and note not in result:
            result.append(note)
        if len(result) >= 32:
            break
    return result


def _is_login_window(window: WindowInfo) -> bool:
    if window.class_name.lower() in _LOGIN_CLASS_NAMES:
        return True
    title = (window.title or "").lower()
    return "登录" in title or "log in" in title or "login" in title


def _control_identity(control: Any) -> Any:
    for attribute in ("handle", "element_info"):
        try:
            value = getattr(control, attribute)
        except Exception:
            continue
        if value is not None:
            try:
                return int(value)
            except (TypeError, ValueError):
                return str(value)
    return id(control)
