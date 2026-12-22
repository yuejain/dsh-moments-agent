from __future__ import annotations

from dataclasses import dataclass
from typing import Any


@dataclass(frozen=True)
class ProcessInfo:
    """正在运行的进程。"""

    pid: int
    name: str
    exe_path: str | None = None


@dataclass(frozen=True)
class WindowInfo:
    """顶层窗口信息；矩形为屏幕坐标，但本执行器不会用固定坐标点击。"""

    hwnd: int
    title: str
    class_name: str
    process_id: int
    process_name: str
    rect: tuple[int, int, int, int] | None = None
    visible: bool = False
    minimized: bool = False
    dpi_scale: float | None = None

    @property
    def width(self) -> int:
        if not self.rect:
            return 0
        return max(0, self.rect[2] - self.rect[0])

    @property
    def height(self) -> int:
        if not self.rect:
            return 0
        return max(0, self.rect[3] - self.rect[1])

    def to_dict(self) -> dict[str, Any]:
        return {
            "hwnd": self.hwnd,
            "title": self.title,
            "className": self.class_name,
            "processId": self.process_id,
            "processName": self.process_name,
            "rect": list(self.rect) if self.rect else None,
            "visible": self.visible,
            "minimized": self.minimized,
            "dpiScale": self.dpi_scale,
        }


_LOGIN_WINDOW_CLASSES = {
    "wechatloginwndforpc",
    "wechatlogindlgforpc",
    "weixinloginwnd",
    "weixinlogindlg",
}
_LOGIN_TITLE_HINTS = ("登录", "log in", "login")


def _looks_like_login_window(window: WindowInfo) -> bool:
    """登录窗口 / 登录提示窗口不是“已登录主窗口”。"""
    if window.class_name.lower() in _LOGIN_WINDOW_CLASSES:
        return True
    title = (window.title or "").lower()
    return any(hint in title for hint in _LOGIN_TITLE_HINTS)
