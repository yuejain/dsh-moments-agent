from __future__ import annotations

import hmac
import json
import logging
import os
import threading
from collections import OrderedDict
from pathlib import Path
from typing import Any, Mapping
from .account_guard import AccountGuard
from .config import (
    ExecutorConfig,
    ExecutorError,
    PathGuardError,
    VERSION,
    Verification,
    describe_config,
    ensure_directory_under,
    is_within,
    normalize_path,
    require_id_field,
    resolve_under,
    safe_filename_component,
    utc_now_iso,
)
from .executor_delete import DeleteEndpoint
from .executor_logging import _LOGGER
from .executor_prepare import PrepareEndpoint
from .executor_publish import PublishEndpoint
from .geometry_driver import GeometryWechatDriver
from .moments_editor import MomentsEditor, PreparedSnapshot
from .moments_verifier import MomentsVerifier
from .wechat_driver import RealWechatDriver, WechatDriver
from .window_locator import WindowLocator, dpi_awareness


def build_driver(config: ExecutorConfig, logger: logging.Logger) -> WechatDriver:
    """按配置选择驱动：默认 UIA；geometry 必须显式 opt-in。"""
    locator = WindowLocator()
    if getattr(config, "driver", "uia") == "geometry":
        logger.info("启用 geometry 驱动（微信 4.x 几何/像素，opt-in）")
        return GeometryWechatDriver(config, locator=locator, logger=logger)
    return RealWechatDriver(config, locator=locator, logger=logger)


class ExecutorApp(PrepareEndpoint, PublishEndpoint, DeleteEndpoint):
    """桌面执行器应用状态与业务端点实现。"""

    def __init__(
        self,
        config: ExecutorConfig,
        *,
        driver: WechatDriver | None = None,
        token: str,
        logger: logging.Logger | None = None,
    ) -> None:
        config.validate()
        self.config = config
        self._token = token
        self.logger = logger or _LOGGER
        self._screenshot_dir = normalize_path(config.screenshot_dir)
        self._asset_roots = tuple(normalize_path(root) for root in config.asset_roots)
        self._driver = driver or build_driver(config, self.logger)
        self._guard = AccountGuard(
            expected_account_id=config.expected_account_id,
            supported_versions=config.supported_versions,
            trusted_account_source=config.trusted_account_source,
            assumed_client_version=config.assumed_client_version,
        )
        self._verifier = MomentsVerifier(self._driver, config, logger=self.logger)
        self._editor = MomentsEditor(
            self._driver,
            self._guard,
            config,
            self._verifier,
            logger=self.logger,
        )
        self._exec_lock = threading.Lock()
        self._state_lock = threading.Lock()
        self._prepared: OrderedDict[str, PreparedSnapshot] = OrderedDict()
        self._verifications: dict[str, Verification] = {}
        self._deletions: dict[str, dict[str, Any]] = {}
        self._submitted: set[str] = set()
        self._cancelled: set[str] = set()
        self._cancel_events: dict[str, threading.Event] = {}
        self._active_attempt: str | None = None
        self._active_kind: str | None = None
        self._shutdown_hook: Any | None = None
        self._stopping = threading.Event()
        self.started_at = utc_now_iso()
        self.logger.info(
            "桌面执行器初始化：%s",
            json.dumps(describe_config(config), ensure_ascii=False),
        )
        if getattr(self._driver, "requires_uia", True) and not self._driver.uia_available:
            self.logger.warning("UI Automation 客户端库不可用，真实 GUI 操作将被拒绝（DESKTOP_UNSUPPORTED）")

    # -- 生命周期 ---------------------------------------------------------
    def attach_shutdown(self, hook: Any) -> None:
        self._shutdown_hook = hook

    def request_shutdown(self) -> None:
        self._stopping.set()
        with self._state_lock:
            for event in self._cancel_events.values():
                event.set()
        hook = self._shutdown_hook
        if hook is not None:
            hook()

    @property
    def stopping(self) -> bool:
        return self._stopping.is_set()

    @property
    def driver(self) -> WechatDriver:
        return self._driver

    # -- 认证 -------------------------------------------------------------
    def authorize(self, candidate: str | None) -> bool:
        if not candidate:
            return False
        try:
            return hmac.compare_digest(candidate.encode("utf-8"), self._token.encode("utf-8"))
        except (UnicodeError, TypeError):
            return False

    # -- 健康 / 状态 ------------------------------------------------------
    def health(self) -> dict[str, Any]:
        installation = self._driver.get_installation()
        uia_available = bool(self._driver.uia_available)
        driver_kind = str(getattr(self._driver, "driver_kind", "uia"))
        ocr_available = bool(getattr(self._driver, "ocr_available", False))
        admin_privilege = bool(getattr(self._driver, "admin_privilege", False))
        effective_allow_publish = self.config.effective_allow_publish
        if not installation.installed:
            message = "微信客户端未安装或未找到；仅支持 Mock 与准备流程测试，禁止发表"
        elif driver_kind == "geometry":
            geometry_publish = bool(getattr(self.config, "effective_geometry_publish", False))
            if not admin_privilege and bool(getattr(self.config, "geometry_require_admin", False)):
                message = (
                    f"微信客户端已安装（{installation.version or '版本未知'}）；"
                    "geometry 驱动已启用，但配置要求管理员且当前非管理员权限，输入操作会返回 PRIVILEGE_REQUIRED"
                )
            elif not ocr_available:
                message = (
                    f"微信客户端已安装（{installation.version or '版本未知'}）；"
                    "geometry 驱动已启用，但 OCR 不可用，无法核验，真实发布/删除未测试"
                )
            elif not geometry_publish:
                message = (
                    f"微信客户端已安装（{installation.version or '版本未知'}）；"
                    "geometry 驱动已启用但未开启 geometry 发布权限，仅准备、禁止点击发表"
                )
            else:
                message = (
                    f"微信客户端已安装（{installation.version or '版本未知'}）；"
                    f"geometry 驱动与 OCR 已就绪；发表模式 {self.config.mode}，执行时仍需核对账号、内容与桌面状态"
                )
        elif not uia_available:
            message = (
                f"微信客户端已安装（{installation.version or '版本未知'}），"
                "但 Windows UI Automation 客户端库缺失，真实 GUI 操作不可用；"
                "仅支持准备流程的 Mock 测试，真实发布未测试"
            )
        elif not effective_allow_publish:
            message = (
                f"微信客户端已安装（{installation.version or '版本未知'}）；"
                "当前为只准备模式，禁止点击发表"
            )
        else:
            message = (
                f"微信客户端已安装（{installation.version or '版本未知'}）；"
                "控件树尚未验证，发表前必须人工确认，禁止自动重试"
            )
        return {
            "ok": True,
            "version": VERSION,
            "wechatInstalled": bool(installation.installed),
            "wechatVersion": installation.version if installation.installed else None,
            "uiaAvailable": uia_available,
            "allowPublish": effective_allow_publish,
            "mode": self.config.mode,
            "driver": driver_kind,
            "ocrAvailable": ocr_available,
            "adminPrivilege": admin_privilege,
            "geometryRequireAdmin": bool(getattr(self.config, "geometry_require_admin", False)),
            "processDpiAwareness": dpi_awareness(),
            "message": message,
        }

    def _driver_status_extras(self) -> dict[str, Any]:
        """status 中暴露的驱动/OCR/重试/管理员信息（不包含任何敏感值）。"""
        return {
            "driver": str(getattr(self._driver, "driver_kind", "uia")),
            "windowNormalization":{"enabled":self.config.geometry_normalize_window and self.config.driver=='geometry',
                "mode":"physical-pixels","windowSize":[1200,900],"lastResult":getattr(self._driver,'_normalization',None)},
            "processDpiAwareness": dpi_awareness(),
            "geometryRequireAdmin": bool(getattr(self.config, "geometry_require_admin", False)),
            "ocrAvailable": bool(getattr(self._driver, "ocr_available", False)),
            "maxRetries": int(getattr(self.config, "max_publish_click_retries", 0)),
            "adminPrivilege": bool(getattr(self._driver, "admin_privilege", False)),
        }

    def status(self) -> dict[str, Any]:
        try:
            client_status = self._driver.get_status(timeout=self.config.status_timeout)
            payload = {"ok": True}
            payload.update(client_status.to_dict())
            payload.update(self._driver_status_extras())
            return payload
        except ExecutorError as exc:
            payload = {"ok": False, "errorCode": exc.code, "message": exc.message}
            payload.update(
                {
                    "running": False,
                    "loggedIn": False,
                    "accountId": None,
                    "version": None,
                    "interactive": False,
                    "locked": False,
                    "supported": False,
                    "windowTitle": None,
                    "dpiScale": None,
                    "notes": [exc.message],
                }
            )
            payload.update(self._driver_status_extras())
            return payload
        except Exception as exc:  # 保持响应结构稳定，避免插件解析崩溃
            self.logger.exception("读取微信状态未预期异常")
            payload = {
                "ok": False,
                "errorCode": "INTERNAL_ERROR",
                "message": f"读取微信状态失败（{type(exc).__name__}）",
                "running": False,
                "loggedIn": False,
                "accountId": None,
                "version": None,
                "interactive": False,
                "locked": False,
                "supported": False,
                "windowTitle": None,
                "dpiScale": None,
                "notes": ["读取状态异常"],
            }
            payload.update(self._driver_status_extras())
            return payload

    def _artifact_path(self, attempt_id: str, suffix: str) -> str:
        """在配置的截图目录内生成安全产物路径。"""
        safe_filename_component(attempt_id, name="attemptId")
        ensure_directory_under((self._screenshot_dir,), self._screenshot_dir)
        candidate = os.path.join(self._screenshot_dir, f"{attempt_id}{suffix}")
        return resolve_under((self._screenshot_dir,), candidate)

    # -- verify / preview / cancel ---------------------------------------
    def verify(self, attempt_id: str) -> tuple[int, dict[str, Any]]:
        try:
            safe_filename_component(attempt_id, name="attemptId")
        except PathGuardError:
            return 404, {"ok": False, "errorCode": "NOT_FOUND", "message": "attemptId 非法或核验记录不存在"}
        with self._state_lock:
            verification = self._verifications.get(attempt_id)
        if verification is None:
            return 404, {"ok": False, "errorCode": "NOT_FOUND", "message": "没有该 attempt 的核验记录"}
        return 200, verification.to_dict()

    def preview(self, attempt_id: str) -> tuple[int, Any, str]:
        """返回 (HTTP 状态码, PNG 字节或 JSON 字典, Content-Type)。"""
        try:
            safe_filename_component(attempt_id, name="attemptId")
        except PathGuardError:
            return 404, {"ok": False, "errorCode": "PREVIEW_NOT_FOUND", "message": "attemptId 非法"}, "application/json"
        candidates: list[str] = []
        with self._state_lock:
            snapshot = self._prepared.get(attempt_id)
            verification = self._verifications.get(attempt_id)
        # 发布后的核验证据优先于 prepare 阶段截图。
        if verification is not None and verification.evidence_path:
            candidates.append(verification.evidence_path)
        if snapshot is not None and snapshot.screenshot_path:
            candidates.append(snapshot.screenshot_path)
        for suffix in (".png", "-prepared.png", "-published.png"):
            candidates.append(os.path.join(self._screenshot_dir, f"{attempt_id}{suffix}"))
        for candidate in candidates:
            try:
                resolved = resolve_under((self._screenshot_dir,), candidate, must_exist_file=True)
            except PathGuardError:
                continue
            if not is_within(self._screenshot_dir, resolved):
                continue
            try:
                data = Path(resolved).read_bytes()
            except OSError:
                continue
            if not data.startswith(b"\x89PNG\r\n\x1a\n"):
                continue
            return 200, data, "image/png"
        return 404, {"ok": False, "errorCode": "PREVIEW_NOT_FOUND", "message": "该 attempt 没有可用截图"}, "application/json"

    def cancel(self, payload: Mapping[str, Any]) -> tuple[int, dict[str, Any]]:
        try:
            attempt_id = require_id_field(payload, "attemptId")
        except ExecutorError as exc:
            return 200, {"ok": False, "cancelled": False, "errorCode": exc.code, "message": exc.message}
        except Exception:
            return 200, {"ok": False, "cancelled": False, "errorCode": "BAD_REQUEST", "message": "取消请求非法"}
        with self._state_lock:
            submitted = attempt_id in self._submitted
            event = self._cancel_events.get(attempt_id)
            active_kind = self._active_kind if self._active_attempt == attempt_id else None
            self._cancelled.add(attempt_id)
        if submitted:
            return 200, {
                "ok": True,
                "cancelled": False,
                "errorCode": "ALREADY_SUBMITTED",
                "message": "已点击发表，无法取消；请人工核对朋友圈",
            }
        if event is not None:
            event.set()
            message = "已请求停止；未点击发表" if active_kind == "prepare" else "已请求停止；发表点击结果请以 publish 响应为准"
            return 200, {"ok": True, "cancelled": True, "message": message}
        return 200, {"ok": True, "cancelled": True, "message": "已请求停止；未点击发表"}

    # -- 调试用 -----------------------------------------------------------
    def snapshot_summary(self) -> dict[str, Any]:
        """仅用于测试/诊断，不含正文与 token。"""
        with self._state_lock:
            return {
                "preparedAttempts": list(self._prepared.keys()),
                "submittedAttempts": sorted(self._submitted),
                "verificationAttempts": list(self._verifications.keys()),
                "deletedAttempts": list(self._deletions.keys()),
                "activeAttempt": self._active_attempt,
                "activeKind": self._active_kind,
            }
