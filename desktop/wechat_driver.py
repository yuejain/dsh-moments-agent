"""微信桌面驱动接口。

三层结构：
- ``WechatDriver``：抽象接口，所有 GUI 操作必须经过它，便于测试注入；
- ``RealWechatDriver``：Windows UI Automation 实现。pywinauto 惰性导入，
  缺失时 ``uia_available=False``，所有 GUI 操作返回 ``DESKTOP_UNSUPPORTED``，
  绝不在 import 阶段崩溃；
- ``FakeWechatDriver``：测试用可编程驱动，不访问网络、不启动真实微信。

安全约束：
- 不硬编码屏幕坐标，只按控件 Name/AutomationId/ControlType 定位；
- 不进行 DLL 注入、协议逆向、数据库读写；只使用 UI Automation + 受限键鼠模拟；
- 每一步失败立即抛 ``ExecutorError``，由上层停止后续步骤；
- 所有 GUI 操作都有时间上限（timeout 参数 + deadline 检查）。
"""
from __future__ import annotations

import logging
import time
from typing import Any, Iterable
from .config import ExecutorError, WechatInstallation, WechatStatus
from .driver_protocol import PublishAttemptError, WechatDriver
from .fake_wechat_driver import FakeWechatDriver
from .uia_controls import _LOGGER, _deadline, _limit_notes, _remaining
from .uia_editor import UiaEditor
from .uia_publish import UiaPublish
from .wechat_clipboard import _clear_clipboard, _open_clipboard_with_retry, _set_clipboard_text
from .window_locator import WindowInfo, WindowLocator


class RealWechatDriver(UiaEditor, UiaPublish, WechatDriver):
    """基于 Windows UI Automation 的真实驱动。

    重要说明（诚实声明）：
    - pywinauto/comtypes 缺失时只做只读状态检测，所有 GUI 操作返回
      ``DESKTOP_UNSUPPORTED``；
    - 即使依赖可用，本机微信 4.1.15.13 的控件树尚未人工验证，相关控件定位
      代码属于“未测试实现”，README 中标记 NOT_TESTED，不能据此声称支持 4.x。
    """

    def __init__(
        self,
        config: Any,
        *,
        locator: WindowLocator | None = None,
        logger: logging.Logger | None = None,
    ) -> None:
        self._config = config
        self._locator = locator or WindowLocator()
        self._logger = logger or _LOGGER
        self._uia_backend: str | None = None
        self._uia_error: str | None = None
        self._comtypes_available = False
        self._pywinauto_version: str | None = None
        self._app: Any | None = None
        self._window: WindowInfo | None = None
        self._editor: Any | None = None
        self._submitted = False
        self._cancel_requested = False
        self._probe_uia()

    # -- 依赖探测 ---------------------------------------------------------
    def _probe_uia(self) -> None:
        try:
            import pywinauto  # type: ignore[import-not-found]

            self._uia_backend = "pywinauto"
            self._pywinauto_version = getattr(pywinauto, "__version__", "unknown")
            self._logger.info("UI Automation 后端可用：pywinauto %s", self._pywinauto_version)
        except Exception as exc:  # ImportError 或其他装载失败都不允许崩溃
            self._uia_backend = None
            self._uia_error = f"{type(exc).__name__}: {exc}"
            self._logger.info("pywinauto 不可用（%s），真实 GUI 操作将返回 DESKTOP_UNSUPPORTED", self._uia_error)
        try:
            import comtypes  # type: ignore[import-not-found]  # noqa: F401

            self._comtypes_available = True
        except Exception:
            self._comtypes_available = False

    @property
    def uia_available(self) -> bool:
        return self._uia_backend is not None

    def _require_uia(self) -> None:
        if not self.uia_available:
            detail = "未安装 pywinauto（Windows UI Automation 客户端库缺失）"
            if self._comtypes_available:
                detail += "；仅检测到 comtypes，但未实现直接 UIA 封装"
            raise ExecutorError("DESKTOP_UNSUPPORTED", detail + "，无法执行真实 GUI 操作；仅支持 Mock 测试")

    # -- 安装与状态 -------------------------------------------------------
    def get_installation(self) -> WechatInstallation:
        return self._locator.detect_installation(self._config.wechat_exe_names)

    def _wechat_processes(self) -> list[Any]:
        exe_lower = {name.lower() for name in self._config.wechat_exe_names}
        return [process for process in self._locator.list_processes() if process.name.lower() in exe_lower]

    def get_status(self, timeout: float | None = None) -> WechatStatus:
        deadline = _deadline(timeout if timeout is not None else self._config.status_timeout)
        installation = self.get_installation()
        interactive, locked, notes = self._locator.is_interactive_desktop()
        notes = list(notes)
        processes = self._wechat_processes() if installation.installed else []
        window: WindowInfo | None = None
        login_window: WindowInfo | None = None
        if installation.installed:
            # 进程枚举可能因完整性级别/ACL 看不到高权限微信进程；
            # 窗口存在同样说明客户端在运行，不能仅凭进程列表判定“未运行”。
            window = self._locator.find_main_window(
                self._config.wechat_exe_names,
                self._config.wechat_window_titles,
                self._config.wechat_window_classes,
            )
            login_window = self._locator.find_login_window(self._config.wechat_exe_names)
        running = bool(processes) or window is not None or login_window is not None
        logged_in = False
        account_id: str | None = None
        version = installation.version if installation.installed else None
        if not installation.installed:
            notes.append("未找到微信客户端（WeChat.exe / Weixin.exe）")
        if running:
            if window is not None:
                logged_in = True
            elif login_window is not None:
                window = login_window
                logged_in = False
                notes.append("检测到微信登录窗口，当前未登录")
            else:
                notes.append("微信进程存在，但未找到主窗口（可能仍在启动或已最小化到托盘）")
            if logged_in and self.uia_available:
                account_id = self.read_account_id(timeout=_remaining(deadline))
                if account_id is None:
                    notes.append("无法通过 UI Automation 可靠读取登录 wxid，账号需人工确认")
            elif logged_in and not self.uia_available:
                notes.append("UI Automation 库缺失，无法读取登录账号")
        else:
            notes.append("微信客户端未运行")
        supported = bool(
            installation.installed
            and version is not None
            and self.uia_available
            and version in tuple(self._config.supported_versions)
        )
        assumed_version = getattr(self._config, "assumed_client_version", None)
        if assumed_version:
            # 已由人工确认当前运行的是该版本（高权限进程路径不可读时，文件版本探测
            # 可能来自另一个安装）。仅在显式配置时覆盖，且版本必须在支持列表内。
            version = assumed_version
            supported = bool(
                installation.installed and self.uia_available and assumed_version in tuple(self._config.supported_versions)
            )
            notes.append(f"使用已配置的假定客户端版本 {assumed_version}（已人工确认），supported={supported}")
        if installation.installed and version and version not in tuple(self._config.supported_versions):
            notes.append(
                f"客户端版本 {version} 未在已验证列表 {list(self._config.supported_versions)} 内，supported=false"
            )
        if installation.installed and not self.uia_available:
            notes.append("UI Automation 客户端库缺失（pywinauto/comtypes 均不可用），真实发布未测试")
        window_title = window.title if window is not None else None
        dpi_scale = window.dpi_scale if window is not None else None
        return WechatStatus(
            running=running,
            logged_in=logged_in,
            account_id=account_id,
            version=version,
            interactive=interactive,
            locked=locked,
            supported=supported,
            window_title=window_title,
            dpi_scale=dpi_scale,
            notes=_limit_notes(notes),
        )

    def read_account_id(self, timeout: float | None = None) -> str | None:
        """尝试从 UI Automation 控件文本中读取 wxid；读不到返回 None，绝不猜测。"""
        if not self.uia_available:
            return None
        try:
            window = self._locator.find_main_window(
                self._config.wechat_exe_names,
                self._config.wechat_window_titles,
                self._config.wechat_window_classes,
            )
            if window is None:
                return None
            app = self._connect(window.hwnd, timeout)
            main = app.window(handle=window.hwnd)
            pattern = r"wxid_[A-Za-z0-9_-]+"
            for control in main.descendants():
                try:
                    name = control.window_text()
                except Exception:
                    continue
                if name and name.startswith("wxid_"):
                    return name.strip()
            return None
        except Exception as exc:
            self._logger.info("读取微信账号失败（已按未验证处理）：%s", type(exc).__name__)
            return None

    # -- 就绪检查与 UIA 基础工具 -----------------------------------------
    def _require_ready(self, timeout: float | None = None) -> WechatStatus:
        self._require_uia()
        status = self.get_status(timeout)
        if not status.interactive:
            raise ExecutorError("INTERACTIVE_DESKTOP_UNAVAILABLE", "当前没有可交互桌面（锁屏或会话断开），已停止操作")
        if not status.running:
            raise ExecutorError("WECHAT_NOT_RUNNING", "微信客户端未运行，已停止操作")
        if not status.logged_in:
            raise ExecutorError("WECHAT_NOT_LOGGED_IN", "微信未登录，已停止操作")
        window = self._locator.find_main_window(
            self._config.wechat_exe_names,
            self._config.wechat_window_titles,
            self._config.wechat_window_classes,
        )
        if window is None:
            raise ExecutorError("WINDOW_NOT_FOUND", "未找到微信主窗口，已停止操作")
        self._window = window
        return status

    def _connect(self, hwnd: int, timeout: float | None = None) -> Any:
        self._require_uia()
        try:
            from pywinauto import Application  # type: ignore[import-not-found]
        except Exception as exc:  # pragma: no cover - 惰性导入兜底
            raise ExecutorError("DESKTOP_UNSUPPORTED", "pywinauto 不可用，无法连接微信窗口") from exc
        try:
            app = Application(backend="uia").connect(
                handle=hwnd,
                timeout=timeout if timeout is not None else self._config.status_timeout,
            )
            self._app = app
            return app
        except Exception as exc:
            raise ExecutorError("WINDOW_NOT_FOUND", f"无法连接微信窗口：{type(exc).__name__}") from exc

    def _main_window(self, timeout: float | None = None) -> Any:
        self._require_ready(timeout)
        assert self._window is not None
        app = self._connect(self._window.hwnd, timeout)
        try:
            return app.window(handle=self._window.hwnd)
        except Exception as exc:
            raise ExecutorError("WINDOW_NOT_FOUND", "无法定位微信主窗口控件") from exc

    def _find_descendant(
        self,
        root: Any,
        *,
        names: Iterable[str] = (),
        auto_ids: Iterable[str] = (),
        control_types: Iterable[str] = (),
        timeout: float | None = None,
    ) -> Any | None:
        """按 Name / AutomationId / ControlType 组合定位子控件，找不到返回 None。"""
        deadline = _deadline(timeout if timeout is not None else self._config.status_timeout)
        name_list = list(names)
        auto_id_list = list(auto_ids)
        type_list = list(control_types)
        while True:
            for name in name_list:
                for control_type in type_list or (None,):
                    try:
                        spec = {"title": name}
                        if control_type:
                            spec["control_type"] = control_type
                        return root.child_window(**spec).wait("exists", timeout=0.5)
                    except Exception:
                        continue
            for auto_id in auto_id_list:
                try:
                    return root.child_window(auto_id=auto_id).wait("exists", timeout=0.5)
                except Exception:
                    continue
            # 只给 ControlType（例如编辑器正文 Edit）时直接按类型找第一个可见控件。
            for control_type in (() if name_list or auto_id_list else type_list):
                try:
                    candidate = root.child_window(control_type=control_type).wait("exists", timeout=0.5)
                    if candidate is not None:
                        return candidate
                except Exception:
                    continue
            if _remaining(deadline) <= 0:
                return None
            time.sleep(0.1)

    def _find_in_editor(self, names: Iterable[str], auto_ids: Iterable[str], control_types: Iterable[str]) -> Any:
        if self._editor is None:
            raise ExecutorError("WINDOW_NOT_FOUND", "朋友圈编辑窗口未打开，已停止操作")
        control = self._find_descendant(
            self._editor,
            names=names,
            auto_ids=auto_ids,
            control_types=control_types,
            timeout=self._config.status_timeout,
        )
        if control is None:
            raise ExecutorError("WINDOW_NOT_FOUND", "未找到朋友圈编辑器控件，已停止操作")
        return control
