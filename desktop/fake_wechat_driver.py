from __future__ import annotations

import os
import time
from typing import Sequence
from .config import (
    ExecutorError,
    Verification,
    WechatInstallation,
    WechatStatus,
    normalize_path,
    utc_now_iso,
)
from .driver_protocol import PublishAttemptError, WechatDriver
from .window_locator import solid_png


class FakeWechatDriver(WechatDriver):
    """可编程假驱动：只用于单元测试，不访问网络、不启动微信、不点击桌面。"""

    def __init__(
        self,
        *,
        installed: bool = True,
        exe_path: str = r"C:\fake\Weixin\Weixin.exe",
        version: str = "4.1.10.27",
        supported: bool = True,
        running: bool = True,
        logged_in: bool = True,
        account_id: str | None = "wxid_fake_account",
        interactive: bool = True,
        locked: bool = False,
        window_found: bool = True,
        text_match: bool = True,
        text_override: str | None = None,
        upload_fail: bool = False,
        set_visibility_fail: bool = False,
        screenshot_fail: bool = False,
        publish_outcome: str = "verified",
        status_error: ExecutorError | None = None,
        delay_seconds: float = 0.0,
        delay_stage: str = "",
        supports_partial: bool = True,
    ) -> None:
        self.installed = installed
        self.exe_path = exe_path
        self.version = version
        self.supported = supported
        self.running = running and installed
        self.logged_in = logged_in
        self.account_id = account_id
        self.interactive = interactive
        self.locked = locked
        self.window_found = window_found
        self.text_match = text_match
        self.text_override = text_override
        self.upload_fail = upload_fail
        self.set_visibility_fail = set_visibility_fail
        self.screenshot_fail = screenshot_fail
        self.publish_outcome = publish_outcome
        self.status_error = status_error
        self.delay_seconds = float(delay_seconds)
        self.delay_stage = delay_stage
        self.supports_partial = supports_partial

        self.calls: list[str] = []
        self.editor_open = False
        self.prepared_text = ""
        self.prepared_images: list[str] = []
        self.visibility = "PUBLIC"
        self.clicked = False
        self.click_count = 0
        self.verify_count = 0
        self.screenshot_paths: list[str] = []
        self._cancel_requested = False

    @property
    def uia_available(self) -> bool:
        return True

    @property
    def driver_kind(self) -> str:
        return "fake"

    def _stage(self, name: str) -> None:
        self.calls.append(name)
        if self.delay_seconds > 0 and self.delay_stage == name:
            time.sleep(self.delay_seconds)
        if self._cancel_requested:
            raise ExecutorError("CANCELLED", "操作已取消")

    def get_installation(self) -> WechatInstallation:
        return WechatInstallation(
            installed=self.installed,
            exe_path=self.exe_path if self.installed else None,
            version=self.version if self.installed else None,
            notes=[] if self.installed else ["未找到微信客户端"],
        )

    def get_status(self, timeout: float | None = None) -> WechatStatus:
        self._stage("get_status")
        if self.status_error is not None:
            raise self.status_error
        running = bool(self.installed and self.running)
        logged_in = bool(running and self.logged_in)
        notes: list[str] = []
        if not self.installed:
            notes.append("未找到微信客户端")
        if self.installed and not running:
            notes.append("微信客户端未运行")
        if running and not logged_in:
            notes.append("微信未登录")
        return WechatStatus(
            running=running,
            logged_in=logged_in,
            account_id=self.account_id if logged_in else None,
            version=self.version if self.installed else None,
            interactive=self.interactive,
            locked=self.locked,
            supported=self.supported,
            window_title="微信" if self.window_found and logged_in else None,
            dpi_scale=1.0,
            notes=notes,
        )

    def open_moments_editor(self, timeout: float | None = None) -> None:
        self._stage("open_moments_editor")
        if not self.window_found:
            raise ExecutorError("WINDOW_NOT_FOUND", "未找到微信主窗口，已停止操作")
        if self.locked or not self.interactive:
            raise ExecutorError("INTERACTIVE_DESKTOP_UNAVAILABLE", "当前没有可交互桌面，已停止操作")
        self.editor_open = True

    def fill_text(self, text: str, timeout: float | None = None) -> None:
        self._stage("fill_text")
        if not self.editor_open:
            raise ExecutorError("WINDOW_NOT_FOUND", "朋友圈编辑窗口未打开，已停止操作")
        self.prepared_text = text

    def add_images(self, asset_paths: Sequence[str], timeout: float | None = None) -> None:
        self._stage("add_images")
        if self.upload_fail:
            raise ExecutorError("UPLOAD_FAILED", "图片添加失败，已停止操作")
        self.prepared_images = list(asset_paths)

    def read_back(self, timeout: float | None = None) -> tuple[str, int]:
        self._stage("read_back")
        if self.text_match:
            return self.prepared_text, len(self.prepared_images)
        changed = self.text_override if self.text_override is not None else self.prepared_text + "（内容已变化）"
        return changed, len(self.prepared_images)

    def set_visibility(self, visibility: str, timeout: float | None = None) -> None:
        self._stage("set_visibility")
        if self.set_visibility_fail:
            raise ExecutorError("DESKTOP_UNSUPPORTED", "当前客户端不支持设置可见范围")
        if visibility == "PARTIAL" and not self.supports_partial:
            raise ExecutorError("DESKTOP_UNSUPPORTED", "当前客户端不支持“部分可见”")
        self.visibility = visibility

    def supports_visibility(self, visibility: str) -> bool:
        return visibility != "PARTIAL" or self.supports_partial

    def screenshot(self, dest_path: str, timeout: float | None = None) -> str:
        self._stage("screenshot")
        if self.screenshot_fail:
            raise ExecutorError("WINDOW_NOT_FOUND", "截图失败，已停止操作")
        target = normalize_path(dest_path)
        parent = os.path.dirname(target)
        if parent:
            os.makedirs(parent, exist_ok=True)
        with open(target, "wb") as handle:
            handle.write(solid_png(4, 4, (30, 120, 200)))
        self.screenshot_paths.append(target)
        return target

    def click_publish(self, timeout: float | None = None) -> None:
        self._stage("click_publish")
        self.click_count += 1
        if self.publish_outcome == "click_error":
            raise ExecutorError("WINDOW_BLOCKED", "“发表”按钮不可用，已停止操作")
        if self.publish_outcome == "click_timeout":
            raise PublishAttemptError(
                "UNCERTAIN",
                "点击“发表”后等待界面响应超时，无法确认是否已发布",
                may_have_submitted=True,
            )
        self.clicked = True

    def verify_published(
        self,
        expected_text: str,
        expected_image_count: int,
        *,
        evidence_path: str | None = None,
        timeout: float | None = None,
    ) -> Verification:
        self._stage("verify_published")
        self.verify_count += 1
        if self.publish_outcome == "verify_error":
            raise ExecutorError("WINDOW_NOT_FOUND", "读取朋友圈列表失败，无法确认发布结果")
        if not self.clicked:
            return Verification(verified=False, method="fake-uia-list-readback", notes=["未检测到发表点击"])
        if self.publish_outcome != "verified":
            return Verification(
                verified=False,
                method="fake-uia-list-readback",
                visible_text=expected_text,
                image_count=expected_image_count,
                notes=["无法确认新内容已出现在朋友圈列表"],
            )
        evidence: str | None = None
        if evidence_path:
            try:
                evidence = self.screenshot(evidence_path)
            except ExecutorError:
                evidence = None
        return Verification(
            verified=True,
            method="fake-uia-list-readback",
            published_at=utc_now_iso(),
            visible_text=expected_text,
            image_count=expected_image_count,
            evidence_path=evidence,
            notes=[],
        )
