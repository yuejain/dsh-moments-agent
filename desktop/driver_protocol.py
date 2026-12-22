from __future__ import annotations

import abc
from typing import Any, Sequence
from .config import (
    ExecutorError,
    VISIBILITIES,
    Verification,
    WechatInstallation,
    WechatStatus,
    normalize_text,
)


class PublishAttemptError(ExecutorError):
    """点击“发表”时发生的异常。

    ``may_have_submitted=True`` 表示点击动作可能已经生效（例如点击后等待超时/崩溃），
    上层必须返回 ``uncertain=True`` 并禁止自动重试。
    """

    def __init__(
        self,
        code: str,
        message: str,
        *,
        may_have_submitted: bool,
        retryable: bool | None = None,
    ) -> None:
        super().__init__(code, message, retryable=retryable)
        self.may_have_submitted = bool(may_have_submitted)


class WechatDriver(abc.ABC):
    """桌面微信驱动抽象接口。"""

    @property
    @abc.abstractmethod
    def uia_available(self) -> bool:
        """当前环境是否具备可用的 UI Automation 客户端库。"""

    @property
    def driver_name(self) -> str:
        return type(self).__name__

    @property
    def driver_kind(self) -> str:
        """驱动类型标识（供 /wechat/status 暴露）：uia / geometry / fake。"""
        return "uia"

    @property
    def requires_uia(self) -> bool:
        """执行 GUI 操作是否要求 UIA 客户端库；几何驱动不要求。"""
        return True

    @property
    def supports_delete(self) -> bool:
        """是否支持删除已发布朋友圈（仅几何驱动实现）。"""
        return False

    @abc.abstractmethod
    def get_installation(self) -> WechatInstallation:
        """只读检测客户端安装信息。"""

    @abc.abstractmethod
    def get_status(self, timeout: float | None = None) -> WechatStatus:
        """读取客户端运行/登录/版本/桌面交互状态。"""

    def open_editor_for_assets(self, asset_paths, timeout=None):
        """Return any assets still to be added after opening the editor."""
        self.open_moments_editor(timeout=timeout)
        return asset_paths

    @abc.abstractmethod
    def open_moments_editor(self, timeout: float | None = None) -> None:
        """通过控件身份打开朋友圈发表编辑器（不点击发表）。"""

    @abc.abstractmethod
    def fill_text(self, text: str, timeout: float | None = None) -> None:
        """填写朋友圈正文。"""

    @abc.abstractmethod
    def add_images(self, asset_paths: Sequence[str], timeout: float | None = None) -> None:
        """依次添加图片；任一张失败立即抛 UPLOAD_FAILED。"""

    @abc.abstractmethod
    def read_back(self, timeout: float | None = None) -> tuple[str, int]:
        """读回编辑器正文与图片数量。"""

    @abc.abstractmethod
    def set_visibility(self, visibility: str, timeout: float | None = None) -> None:
        """设置可见范围。"""

    @abc.abstractmethod
    def screenshot(self, dest_path: str, timeout: float | None = None) -> str:
        """把当前编辑窗口截图保存到 dest_path。"""

    @abc.abstractmethod
    def click_publish(self, timeout: float | None = None) -> None:
        """点击“发表”；仅在 server 明确允许发布时调用。"""

    @abc.abstractmethod
    def verify_published(
        self,
        expected_text: str,
        expected_image_count: int,
        *,
        evidence_path: str | None = None,
        timeout: float | None = None,
    ) -> Verification:
        """点击后核验朋友圈列表/详情；无法确认返回 verified=False（不重试）。"""

    def supports_visibility(self, visibility: str) -> bool:
        """当前客户端是否支持该可见范围。"""
        return visibility in VISIBILITIES

    def matches_expected_text(self, visible_text: str, expected_text: str) -> bool:
        """比对 OCR/UIA 读回正文与预期正文。

        默认要求规范化后完全一致（UIA 精确读回）；几何驱动会覆盖为
        “OCR 规范化后包含预期片段”的宽松匹配。
        """
        return normalize_text(visible_text) == normalize_text(expected_text)

    def matches_verified_text(self, visible_text: str, expected_text: str) -> bool:
        """发布后核验的正文匹配口径。

        默认与 ``matches_expected_text`` 相同；几何驱动允许“朋友圈 OCR 片段匹配”
        （朋友圈信息流可能只显示正文的一部分），但编辑窗口读回仍使用更严格的
        ``matches_expected_text``。
        """
        return self.matches_expected_text(visible_text, expected_text)

    def delete_published(
        self,
        expected_text: str,
        *,
        evidence_path: str | None = None,
        timeout: float | None = None,
    ) -> Any:
        """删除已发布的朋友圈（仅几何驱动支持，默认拒绝）。"""
        raise ExecutorError("DESKTOP_UNSUPPORTED", "当前驱动不支持删除已发布朋友圈")

    def cancel(self) -> None:
        """请求停止当前操作（默认无状态；真实驱动在步骤间检查）。"""
        self._cancel_requested = True
