from __future__ import annotations

import logging
from .config import ExecutorError


_LOGGER = logging.getLogger("dsh_moments.desktop.geometry")


# 几何流程等待时间（真实 UI 操作需要给客户端渲染时间；测试通过注入 sleep 跳过）。
_NAV_WAIT = 0.7
_MOMENTS_WAIT = 1.4
_EDITOR_WAIT = 1.3
_MENU_WAIT = 0.5
_PASTE_WAIT = 0.8
_HOVER_WAIT = 0.4
_DIALOG_WAIT = 0.8
_AFTER_DELETE_WAIT = 1.0


# prepare 阶段可重试的错误码白名单（其余错误立即停止）。
_RETRYABLE_PREPARE_CODES = frozenset({"WINDOW_NOT_FOUND", "WINDOW_BLOCKED", "OCR_TIMEOUT"})


# 删除只允许在已测绘的首条动态区域（避免误删其他动态）。
_DELETE_TOP_REGION_RATIO = 0.45


# 已知窗口 profile 尺寸（**物理像素**，与 wechat4_geometry.KNOWN_PROFILES 对齐）。
_STANDARD_WINDOW_SIZE = (1200, 900)
_FALLBACK_WINDOW_SIZE = (1342, 971)
_PROFILE_SIZES = (_STANDARD_WINDOW_SIZE, _FALLBACK_WINDOW_SIZE)


# 纯文字朋友圈编辑器的 OCR 特征（编辑器是独立顶层窗口，只能屏幕捕获）。
# 只使用编辑器独有的文案，避免把朋友圈信息流误判成编辑器。
_EDITOR_HINT_TOKENS = ("这一刻的想法", "谁可以看", "提醒谁看")


def normalization_plan(work_area, width: int = _STANDARD_WINDOW_SIZE[0], height: int = _STANDARD_WINDOW_SIZE[1]):
    """把微信主窗口调整为固定**物理像素**外框尺寸（不低于已知 profile 尺寸）。

    微信 4.x 的 Qt 界面按物理像素布局，profile 坐标也是物理像素；窗口尺寸必须
    以物理像素匹配 profile，才能复用已验证的点击点位。这里不修改显示器分辨率、
    系统缩放或发布权限，只调整微信窗口。
    """
    width, height = int(width), int(height)
    if width <= 0 or height <= 0:
        raise ExecutorError("WINDOW_BLOCKED", "标准窗口尺寸非法，已停止尺寸调整")
    left, top, right, bottom = work_area
    avail_w, avail_h = right - left, bottom - top
    if width > avail_w or height > avail_h:
        raise ExecutorError(
            "WINDOW_BLOCKED",
            f"当前显示器可用区域 {avail_w}×{avail_h} 物理像素无法容纳标准微信窗口 "
            f"{width}×{height}；请使用分辨率足够的显示器后重试",
        )
    x = left + (avail_w - width) // 2
    y = top + (avail_h - height) // 2
    return {
        "windowSize": [width, height],
        "physicalSize": [width, height],
        "workArea": list(work_area),
        "rect": [x, y, width, height],
    }
