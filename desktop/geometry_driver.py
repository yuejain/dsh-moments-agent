"""微信 4.x 几何/像素驱动（opt-in，默认不启用）。

背景
----
微信 4.1.10.27 的 Qt 窗口不暴露可用 UIA 控件树，已验证的发布路径是
「窗口几何 + 绿色按钮像素检测 + 剪贴板/右键菜单粘贴 + OCR 读回」。

2026-10-25 实测修正（150% DPI 环境）：
- 微信 4.x 的 Qt 界面按**物理像素**布局，KNOWN_PROFILES 坐标也是物理像素；
  因此窗口归一化目标是 **1200×900 物理像素**（不是逻辑像素）。按 DPI 放大到
  1800×1350 会让所有点位落在错误控件上（1.1.8 的回归）。
- 朋友圈文字编辑器与右键菜单是**独立顶层窗口**：PrintWindow(主窗口) 截不到它们，
  默认逐个 PrintWindow 截图并按层级合成后再做 OCR/绿色按钮检测/读回核验。
  geometryBackgroundCapture=false 可显式使用旧版前台 BitBlt。
- 执行器进程必须 Per-Monitor-V2 DPI 感知，否则 SetCursorPos / GetWindowRect
  会被系统二次缩放；``ensure_dpi_aware()`` 在驱动构造时兜底。
- 管理员权限：微信进程未提权时，同完整性（非管理员）输入是允许的；默认按目标
  进程提权状态自动判断（``geometry_require_admin=False``），只有微信本身提权时
  才要求管理员。

安全边界
--------
- 不进行键盘注入（Ctrl+V 被微信 4.x 拦截）；文本只通过剪贴板 + 鼠标右键菜单；
- 所有点击前必须用像素检测确认绿色「发表」按钮；检测不到时绝不盲点；
- 所有屏幕捕获前必须确认前台窗口属于微信进程，且微信窗口矩形未被移动/缩放；
- OCR 不可用/超时：返回 ``OCR_UNAVAILABLE`` / ``OCR_TIMEOUT``，不伪造成功；
- 点击后无法确认（编辑器关闭状态未知、出现错误 toast、按钮仍在）：
  返回 uncertain，禁止自动二次点击（仅白名单条件下允许有限重试）；
- 删除只针对 OCR 匹配到的首条动态，匹配不到/多条匹配/区域未知时拒绝删除。

测试
----
所有副作用（截图、OCR、鼠标、剪贴板、管理员判定、sleep）均可注入，
单元测试不需要真实微信、不需要 PIL/winsdk。
"""
from __future__ import annotations

import logging
import time
from typing import Any, Callable
from .config import (
    ExecutorConfig,
    ExecutorError,
    QUIET_PREPARE_VERSIONS,
    WechatInstallation,
    WechatStatus,
    normalize_path,
)
from .geometry_delete import GeometryDelete
from .geometry_editor import GeometryEditor
from .geometry_evidence import DeleteOutcome, GeometryEvidence
from .geometry_input import (
    ClipboardController,
    InputController,
    Win32Clipboard,
    Win32InputController,
    is_admin,
)
from .geometry_profile import _LOGGER, _STANDARD_WINDOW_SIZE, normalization_plan
from .geometry_publish import GeometryPublish
from .geometry_window import GeometryWindow
from .ocr import OcrProvider, create_ocr_provider
from .wechat4_geometry import WeChat4Geometry
from .wechat_driver import WechatDriver
from .window_locator import (
    WindowInfo,
    WindowLocator,
    ensure_dpi_aware,
    process_is_elevated,
    window_process_id,
)


class GeometryWechatDriver(GeometryWindow, GeometryEvidence, GeometryEditor, GeometryPublish, GeometryDelete, WechatDriver):
    """微信 4.x 几何/像素驱动（opt-in，需要管理员权限 + 显式发布授权）。"""

    def __init__(
        self,
        config: ExecutorConfig,
        *,
        locator: WindowLocator | None = None,
        ocr: OcrProvider | None = None,
        input_controller: InputController | None = None,
        clipboard: ClipboardController | None = None,
        capture_rgb: Callable[[], tuple[int, int, list[bytes]]] | None = None,
        capture_png: Callable[[str], str] | None = None,
        admin_check: Callable[[], bool] | None = None,
        sleep_fn: Callable[[float], None] = time.sleep,
        logger: logging.Logger | None = None,
    ) -> None:
        self._config = config
        self._locator = locator or WindowLocator()
        self._logger = logger or _LOGGER
        self._sleep_fn = sleep_fn
        # 几何点位的坐标是物理像素：必须在任何窗口/鼠标调用前完成 DPI 感知。
        self._dpi_awareness = ensure_dpi_aware()
        if self._dpi_awareness not in ("per-monitor-v2", "per-monitor", "system-aware"):
            self._logger.warning("进程 DPI 感知未生效（%s），鼠标/窗口坐标可能被系统缩放", self._dpi_awareness)
        self._ocr = ocr if ocr is not None else create_ocr_provider(
            ocr_python=getattr(config, "ocr_python", None),
            timeout=float(getattr(config, "geometry_ocr_timeout", 20.0)),
            logger=self._logger,
        )
        if input_controller is None and config.geometry_background_input:
            from .background_input import BackgroundInputController
            input_controller = BackgroundInputController(sleep_fn=sleep_fn)
        self._input = input_controller or Win32InputController(sleep_fn=sleep_fn)
        self._clipboard = clipboard or Win32Clipboard()
        self._capture_rgb_fn = capture_rgb
        self._capture_png_fn = capture_png
        self._admin_check = admin_check or is_admin

        self._window: WindowInfo | None = None
        self._geometry: WeChat4Geometry | None = None
        self._editor_open = False
        self._editor_text = ""
        self._last_visible_text = ""
        self._paste_point: tuple[int, int] | None = None
        self._submitted = False
        self._cancel_requested = False
        self._admin_cached: bool | None = None
        self._normalization = None
        self._quiet = None
        self._quiet_scope = False
        self._quiet_cancel = None
        self._moments_canvas = None
        self._screenshot_dir = normalize_path(config.screenshot_dir)

    def execution_session(self, cancel_event=None):
        from .quiet_session import driver_session
        return driver_session(self, cancel_event)

    def _quiet_window(self, main):
        if not self._quiet_scope:
            raise ExecutorError('WINDOW_BLOCKED', '隐身模式必须在有清理边界的执行会话中运行')
        if self._quiet is None:
            from .quiet_session import QuietSession
            session = QuietSession(self._locator, self._input, main,
                cancel_event=self._quiet_cancel, timeout=max(self._config.prepare_timeout,
                    self._config.click_timeout + self._config.verify_timeout))
            self._quiet = session.__enter__()
            # A prepared editor survives between prepare and publish leases.
            if self._editor_open:
                embedded = (self._moments_canvas or {}).get("kind") == "embedded"
                target = session.main if embedded else session.moments()
                if target is None:
                    raise ExecutorError('WINDOW_NOT_FOUND', '已准备任务的朋友圈窗口已关闭')
                from .quiet_session import same_window
                if self._window is None or not same_window(self._window, target):
                    raise ExecutorError('WINDOW_BLOCKED', '已准备任务的朋友圈窗口身份已变化')
                session.bind(target)
        return self._quiet.current()

    def scroll_moments(self, delta=-120, *, pseudo_activate=False, verify=False):
        from .quiet_canvas import scroll
        if self._config.geometry_quiet_mode and self._quiet is None:
            if not self._quiet_scope:
                with self.execution_session():
                    return self.scroll_moments(delta, pseudo_activate=pseudo_activate, verify=verify)
            self._require_geometry_ready()
            existing = self._quiet.moments()
            if existing is not None:
                self._quiet.bind(existing)
        return scroll(self, delta, pseudo_activate, verify=verify)

    # -- 驱动能力标识 -----------------------------------------------------
    @property
    def uia_available(self) -> bool:
        # 几何驱动不依赖 UIA；health 仍会如实显示 UIA 库探测结果（Real 驱动）。
        return False

    @property
    def driver_kind(self) -> str:
        return "geometry"

    @property
    def requires_uia(self) -> bool:
        return False

    @property
    def supports_delete(self) -> bool:
        return not self._config.geometry_quiet_mode

    @property
    def ocr_available(self) -> bool:
        try:
            return bool(self._ocr.available)
        except Exception:
            return False

    @property
    def admin_privilege(self) -> bool:
        if self._admin_cached is None:
            try:
                self._admin_cached = bool(self._admin_check())
            except Exception:
                self._admin_cached = False
        return bool(self._admin_cached)

    # -- 安装 / 状态 ------------------------------------------------------
    def get_installation(self) -> WechatInstallation:
        return self._locator.detect_installation(self._config.wechat_exe_names)

    def _wechat_processes(self) -> list[Any]:
        exe_lower = {name.lower() for name in self._config.wechat_exe_names}
        return [process for process in self._locator.list_processes() if process.name.lower() in exe_lower]

    def _quiet_mode_supported(self, version):
        from .executor_protocol import QUIET_SUBMIT_VERSIONS, SUBMIT_MODES
        if version not in QUIET_PREPARE_VERSIONS or self._config.mode == "PREPARE_ONLY":
            return True
        return (version in QUIET_SUBMIT_VERSIONS and self._config.trusted_account_source == "local"
                and self._config.mode in SUBMIT_MODES)

    def get_status(self, timeout: float | None = None) -> WechatStatus:
        installation = self.get_installation()
        interactive, locked, notes = self._locator.is_interactive_desktop()
        notes = list(notes)
        window: WindowInfo | None = None
        login_window: WindowInfo | None = None
        if installation.installed:
            window = self._locator.find_main_window(
                self._config.wechat_exe_names,
                self._config.wechat_window_titles,
                self._config.wechat_window_classes,
            )
            login_window = self._locator.find_login_window(self._config.wechat_exe_names)
        processes = self._wechat_processes() if installation.installed else []
        running = bool(processes) or window is not None or login_window is not None
        logged_in = window is not None
        if not installation.installed:
            notes.append("未找到微信客户端（WeChat.exe / Weixin.exe）")
        if running and window is None:
            notes.append("未找到微信主窗口（可能未登录或最小化到托盘）")
        elif not running:
            notes.append("微信客户端未运行")
        version = installation.version if installation.installed else None
        assumed_version = getattr(self._config, "assumed_client_version", None)
        if self._config.geometry_quiet_mode and window is not None:
            from .window_locator import _file_version
            executable = next((p.exe_path for p in processes if p.pid == window.process_id), None)
            version = _file_version(executable) if executable else None
        elif assumed_version and not self._config.geometry_quiet_mode:
            version = assumed_version
            notes.append(f"使用已配置的假定客户端版本 {assumed_version}（已人工确认）")
        supported = bool(
            installation.installed
            and version is not None
            and version in tuple(self._config.supported_versions)
        )
        if self._config.geometry_quiet_mode and not self._quiet_mode_supported(version):
            supported = False
            notes.append(f"{version} 不支持所选隐身执行模式或账号来源")
        if installation.installed and version and version not in tuple(self._config.supported_versions):
            notes.append(
                f"客户端版本 {version} 未在 geometry 已验证列表 {list(self._config.supported_versions)} 内，supported=false"
            )
        notes.append("geometry 模式：窗口几何 + 像素/OCR，不是 UIA 控件树（opt-in）")
        notes.append(f"进程 DPI 感知：{self._dpi_awareness}（物理像素坐标）")
        if self.ocr_available:
            notes.append("OCR 可用（DSH Python 3.12 + winsdk）")
        else:
            reason = getattr(self._ocr, "unavailable_reason", "")
            notes.append(f"OCR 不可用：{reason or '未找到 DSH Python/winsdk'}")
        target_elevated = self._wechat_target_elevated()
        if self.admin_privilege:
            notes.append("已具备管理员权限，可执行鼠标输入")
        elif getattr(self._config, "geometry_require_admin", False):
            notes.append("未以管理员身份运行且配置要求管理员：prepare/publish/delete 返回 PRIVILEGE_REQUIRED")
        elif target_elevated is False:
            notes.append("微信进程未提权：使用同完整性输入（非管理员）执行；不会降级为盲点")
        else:
            notes.append(
                "未以管理员身份运行且无法确认微信进程未提权：prepare/publish/delete 返回 PRIVILEGE_REQUIRED"
            )
        source = self._config.trusted_account_source
        account_id = None
        if source == "local" and window and not login_window:
            from .local_account import active_account
            account_id = active_account(window.process_id)
            if account_id and window_process_id(window.hwnd) != window.process_id:
                account_id = None
            notes.append("当前微信进程的账号目录已核验" if account_id else "无法唯一核验当前微信进程的账号目录")
        elif source == "uia":
            notes.append("几何驱动可使用 local 模式核验当前窗口所属的微信账号")
        return WechatStatus(
            running=running,
            logged_in=logged_in,
            account_id=account_id,
            version=version,
            interactive=interactive,
            locked=locked,
            supported=supported,
            window_title=window.title if window is not None else None,
            dpi_scale=window.dpi_scale if window is not None else None,
            notes=notes[:32],
        )

    # -- 取消 -------------------------------------------------------------
    def cancel(self) -> None:
        self._cancel_requested = True

    def _check_cancel(self) -> None:
        if self._cancel_requested:
            raise ExecutorError("CANCELLED", "操作已取消，未点击发表")

    # -- 就绪检查 ---------------------------------------------------------
    def _wechat_process_ids(self) -> list[int]:
        return [int(process.pid) for process in self._wechat_processes()]

    def _wechat_target_elevated(self) -> bool | None:
        """微信进程是否提权。None = 无法确认（调用方按需拒绝）。"""
        pids = self._wechat_process_ids()
        if not pids:
            return None
        elevated = [process_is_elevated(pid) for pid in pids]
        if any(value is None for value in elevated):
            return None
        return any(bool(value) for value in elevated)

    def _admin_gate_error(self, *, require_admin: bool) -> str | None:
        """返回需要拒绝的原因；None 表示可以继续执行鼠标输入。"""
        if not require_admin or self.admin_privilege:
            return None
        if getattr(self._config, "geometry_require_admin", False):
            return "几何驱动配置为必须管理员运行；请以管理员身份启动执行器（不会降级为盲点）"
        target_elevated = self._wechat_target_elevated()
        if target_elevated is False:
            return None
        state = "无法确认（权限不足或进程已退出）" if target_elevated is None else "已提权"
        return (
            f"微信进程{state}，非管理员进程无法安全执行鼠标输入（UIPI 限制）；"
            "请以管理员身份启动执行器，或确认微信未提权后重试"
        )

    def _require_geometry_ready(self, *, require_admin: bool = True) -> WechatStatus:
        self._check_cancel()
        if not self._input.available:
            raise ExecutorError("DESKTOP_UNSUPPORTED", "鼠标输入控制器不可用（非 Windows 平台）")
        status = self.get_status()
        if not status.interactive or status.locked:
            reason = "锁屏" if status.locked else "没有可交互桌面（请退出屏保、恢复远程连接或切回微信所在桌面）"
            raise ExecutorError("INTERACTIVE_DESKTOP_UNAVAILABLE", f"当前{reason}，已停止操作")
        if not status.running:
            raise ExecutorError("WECHAT_NOT_RUNNING", "微信客户端未运行，请人工启动微信后重试")
        if not status.logged_in:
            raise ExecutorError("WECHAT_NOT_LOGGED_IN", "微信未登录或未找到主窗口，请人工登录后重试")
        if not status.supported:
            if self._config.geometry_quiet_mode and not self._quiet_mode_supported(status.version):
                raise ExecutorError("CLIENT_VERSION_UNSUPPORTED", f"{status.version} 不支持所选隐身执行模式或账号来源；可使用 PREPARE_ONLY")
            raise ExecutorError(
                "CLIENT_VERSION_UNSUPPORTED",
                f"客户端版本 {status.version or '未知'} 未在 geometry 已验证列表 "
                f"{list(self._config.supported_versions)} 内，已停止操作",
            )
        admin_error = self._admin_gate_error(require_admin=require_admin)
        if admin_error is not None:
            raise ExecutorError("PRIVILEGE_REQUIRED", admin_error)
        window = self._locator.find_main_window(
            self._config.wechat_exe_names,
            self._config.wechat_window_titles,
            self._config.wechat_window_classes,
        )
        if window is None or window.rect is None:
            raise ExecutorError("WINDOW_NOT_FOUND", "未找到微信主窗口或无法读取窗口矩形，已停止操作")
        if self._config.geometry_quiet_mode:
            window = self._quiet_window(window)
        self._window = window
        self._set_geometry(window)
        return status


def create_geometry_driver(
    config: ExecutorConfig,
    *,
    locator: WindowLocator | None = None,
    ocr: OcrProvider | None = None,
    logger: logging.Logger | None = None,
) -> GeometryWechatDriver:
    return GeometryWechatDriver(config, locator=locator, ocr=ocr, logger=logger)
