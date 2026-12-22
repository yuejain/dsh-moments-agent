#!/usr/bin/env python3
"""DSH Moments Agent 的 Windows 桌面管理客户端（Tkinter）。

启动：``Start-Moments-Client.cmd`` 或
``<DSH python> client/app.py [--config 客户端配置路径]``。

安全边界：
- 只调用本机管理 API（``docs/architecture/admin-api.md``），不直接读写 SQLite；
- 管理令牌在每次请求时从 ``data/admin-token.txt`` 读取，绝不写入配置文件、
  日志、异常文本或界面；
- 批准/发表/准备/取消/暂停/Kill Switch 等写操作都有二次确认；
- 发表不会静默重试，后端错误码（如 ``PUBLISH_MODE_DISABLED``）原样展示。
"""

from __future__ import annotations

import sys
from pathlib import Path

if __package__ in (None, ""):
    sys.path.insert(0, str(Path(__file__).resolve().parent.parent))

import argparse
import os
import tkinter as tk
import tkinter.font as tkfont
import webbrowser
from tkinter import messagebox, ttk

from client import __version__ as CLIENT_VERSION
from client.api_client import AdminApiClient, ApiError
from client.config import ClientSettings, ConfigError, load_settings, masked_settings
from client.gui.approval import ApprovalView
from client.gui.create import CreateView
from client.gui.history import HistoryView
from client.gui.overview import OverviewView
from client.gui.publication import PublicationActions
from client.gui.settings import SettingsView
from client.gui.task_actions import TaskActions
from client.gui.task_detail import TaskDetailView
from client.gui.tasks import TaskListView
from client.gui.thumbnail import PIL_AVAILABLE, ThumbnailPreview
from client.gui.widgets import (
    ADAPTER_STATUS_ZH,
    APPROVAL_STATUS_ZH,
    APP_TITLE,
    ATTEMPT_STATE_ZH,
    AsyncJobs,
    JOB_POLL_MS,
    KILL_SWITCH_WARNING,
    SOURCE_TYPE_OPTIONS,
    STATE_ZH,
    TERMINAL_STATES,
    adapter_status_text,
    approval_status_text,
    attempt_state_text,
    clear_tree,
    local_time,
    make_text_area,
    make_tree,
    pretty_json,
    set_text,
    set_widgets_enabled,
    short_hash,
    short_time,
    shorten,
    state_short,
    state_text,
)


class MomentsClientApp(
    OverviewView,
    CreateView,
    ApprovalView,
    TaskListView,
    TaskDetailView,
    TaskActions,
    PublicationActions,
    HistoryView,
    SettingsView,
    ThumbnailPreview,
    tk.Tk,
):
    def __init__(self, settings: ClientSettings, config_path: Path | None = None, initial_tab: int = 0) -> None:
        super().__init__()
        self.settings = settings
        self.config_path = Path(config_path) if config_path is not None else settings.config_path
        self.api: AdminApiClient | None = None

        self.health: dict[str, object] | None = None
        self.status: dict[str, object] | None = None
        self.task_summaries: list[dict[str, object]] = []
        self.task_detail: dict[str, object] | None = None
        self.selected_task_id: str | None = None
        self.approval_rows: list[dict[str, object]] = []
        self.selected_approval_id: str | None = None
        self.history_data: dict[str, object] | None = None
        self.persona_data: dict[str, object] | None = None
        self.config_data: dict[str, object] | None = None

        self._suppress_selection = False
        self._settings_loaded = False
        self._thumb_refs: list[object] = []
        self._busy_widgets: dict[str, list[tk.Misc]] = {}
        self._closing = False

        self.title(APP_TITLE)
        self.geometry("1180x760")
        self.minsize(1000, 640)

        self._init_style()
        self._build_topbar()
        self._build_statusbar()
        self._build_tabs()
        self.jobs = AsyncJobs(self, self._handle_async_error)
        self.protocol("WM_DELETE_WINDOW", self._on_close)
        if 0 <= initial_tab < len(self.notebook.tabs()):
            self.notebook.select(initial_tab)
        self.after(250, self.refresh_all)

    # ------------------------------------------------------------------
    # 基础构建
    # ------------------------------------------------------------------
    def _init_style(self) -> None:
        style = ttk.Style(self)
        try:
            style.configure("TNotebook.Tab", padding=(12, 6))
        except tk.TclError:
            pass
        for name in ("TkDefaultFont", "TkTextFont", "TkMenuFont", "TkHeadingFont"):
            try:
                tkfont.nametofont(name).configure(family="Microsoft YaHei UI", size=10)
            except (tk.TclError, ValueError):
                pass

    def _build_topbar(self) -> None:
        bar = ttk.Frame(self, padding=(10, 8, 10, 4))
        bar.pack(fill="x")

        right = ttk.Frame(bar)
        right.pack(side="right")
        ttk.Button(right, text="刷新", command=self.refresh_all).pack(side="left", padx=(0, 4))
        ttk.Button(right, text="管理页", command=self._open_admin_page).pack(side="left", padx=(0, 4))
        ttk.Button(right, text="数据目录", command=self._open_data_dir).pack(side="left")

        left = ttk.Frame(bar)
        left.pack(side="left", fill="x", expand=True)

        self.conn_dot = tk.Label(left, text="●", fg="#8a8a8a", font=("Segoe UI", 13))
        self.conn_dot.pack(side="left")
        self.conn_text = ttk.Label(left, text="未连接")
        self.conn_text.pack(side="left", padx=(2, 8))
        ttk.Separator(left, orient="vertical").pack(side="left", fill="y", padx=6)

        self.account_label = ttk.Label(left, text="账号：—")
        self.account_label.pack(side="left", padx=(0, 12))
        self.mode_label = ttk.Label(left, text="发布模式：—")
        self.mode_label.pack(side="left", padx=(0, 12))
        self.control_label = ttk.Label(left, text="控制：—")
        self.control_label.pack(side="left")

    def _build_statusbar(self) -> None:
        bar = ttk.Frame(self, padding=(10, 3, 10, 5))
        bar.pack(fill="x", side="bottom")
        self.status_var = tk.StringVar(value="就绪")
        ttk.Label(bar, textvariable=self.status_var, anchor="w").pack(side="left", fill="x", expand=True)
        pillow_text = "Pillow 可用" if PIL_AVAILABLE else "Pillow 不可用（图片预览降级）"
        ttk.Label(bar, text=f"客户端 v{CLIENT_VERSION} · {pillow_text}").pack(side="right")

    def _build_tabs(self) -> None:
        self.notebook = ttk.Notebook(self)
        self.notebook.pack(fill="both", expand=True, padx=10, pady=(0, 4))
        self._build_overview_tab()
        self._build_create_tab()
        self._build_approvals_tab()
        self._build_tasks_tab()
        self._build_history_tab()
        self._build_settings_tab()
        self.notebook.bind("<<NotebookTabChanged>>", self._on_tab_changed)

    # ------------------------------------------------------------------
    # 顶栏/状态栏
    # ------------------------------------------------------------------
    def _set_connection(self, state: str, text: str) -> None:
        colors = {"ok": "#2e9e5b", "warn": "#c98512", "error": "#c0392b", "loading": "#8a8a8a", "idle": "#8a8a8a"}
        self.conn_dot.configure(fg=colors.get(state, "#8a8a8a"))
        self.conn_text.configure(text=text)

    def _render_topbar(self) -> None:
        health = self.health or {}
        status = self.status or {}
        control = status.get("control") or {}
        health_control = {
            "paused": health.get("paused"),
            "killSwitch": health.get("killSwitch"),
        }
        paused = control.get("paused", health_control["paused"])
        kill = control.get("killSwitch", health_control["killSwitch"])
        mode = control.get("publishMode") or health.get("publishMode") or "—"
        effective = control.get("effectivePublishMode") or mode
        account = status.get("accountId") or "—"

        self.account_label.configure(text=f"账号：{account}")
        if effective and effective != mode:
            self.mode_label.configure(text=f"发布模式：{mode}（生效：{effective}）")
        else:
            self.mode_label.configure(text=f"发布模式：{mode}")
        state_parts = []
        state_parts.append("已暂停" if paused else "运行中")
        state_parts.append("Kill Switch 开启" if kill else "Kill Switch 关闭")
        self.control_label.configure(text="控制：" + " · ".join(state_parts))

        if kill:
            self._set_connection("error", "已连接（Kill Switch 开启）")
        elif paused:
            self._set_connection("warn", "已连接（系统已暂停）")
        elif health.get("ok"):
            self._set_connection("ok", "已连接")
        else:
            self._set_connection("warn", "已连接（降级）")

    # ------------------------------------------------------------------
    # 概览页
    # ------------------------------------------------------------------

    def _submit(
        self,
        job_id: str,
        work,
        on_success,
        on_error=None,
        *,
        busy_widgets: list[tk.Misc] | None = None,
        busy_message: str | None = None,
        on_finish=None,
    ) -> bool:
        widgets = list(busy_widgets or [])
        previous = self._busy_widgets.get(job_id)
        if previous:
            widgets = list(dict.fromkeys(previous + widgets))

        def finish() -> None:
            set_widgets_enabled(widgets, True)
            self._busy_widgets.pop(job_id, None)
            if on_finish is not None:
                on_finish()

        submitted = self.jobs.submit(job_id, work, on_success, on_error, finish)
        if not submitted:
            self.set_status("已有同类后台任务在执行，请稍候…")
            return False
        if widgets:
            self._busy_widgets[job_id] = widgets
            set_widgets_enabled(widgets, False)
        if busy_message:
            self.set_status(busy_message)
        return True

    def _handle_async_error(self, job_id: str, exc: object) -> None:
        message = self._user_error(exc)
        self.set_status(f"后台任务 {job_id} 失败：{shorten(message, 140)}")

    def _user_error(self, exc: object) -> str:
        if isinstance(exc, ApiError):
            return exc.user_message()
        if isinstance(exc, ConfigError):
            return str(exc)
        if isinstance(exc, BaseException):
            return f"客户端内部错误：{exc}"
        return str(exc)

    def _action_failed(self, label: str, exc: object) -> None:
        message = self._user_error(exc)
        if isinstance(exc, ApiError) and exc.error_code:
            message += f"\n\n错误码：{exc.error_code}"
        if isinstance(exc, ApiError) and exc.kind in ("auth", "connection", "timeout", "config"):
            self._set_connection("error" if exc.kind != "timeout" else "warn", "连接异常")
        self.set_status(f"{label}失败：{shorten(message, 150)}")
        messagebox.showerror(f"{label}失败", message)

    def set_status(self, message: str) -> None:
        text = "" if message is None else str(message)
        if len(text) > 400:
            text = text[:400] + "…"
        self.status_var.set(text)

    # ------------------------------------------------------------------
    # 快捷入口
    # ------------------------------------------------------------------
    def _open_admin_page(self) -> None:
        url = self.settings.base_url.rstrip("/") + "/"
        try:
            webbrowser.open(url)
            self.set_status(f"已尝试在浏览器打开管理页：{url}")
        except Exception as exc:  # noqa: BLE001
            messagebox.showerror("打开管理页失败", f"无法打开浏览器：{exc}")

    def _open_data_dir(self) -> None:
        data_dir = Path(self.settings.data_dir)
        if not data_dir.exists():
            messagebox.showwarning("数据目录不存在", f"数据目录不存在：\n{data_dir}\n\n请确认插件 dataDir 配置。")
            return
        try:
            os.startfile(str(data_dir))  # type: ignore[attr-defined]
        except AttributeError:
            messagebox.showinfo("无法打开", f"当前平台不支持自动打开目录，请手动打开：\n{data_dir}")
        except OSError as exc:
            messagebox.showerror("打开数据目录失败", f"{data_dir}\n\n{exc}")

    # ------------------------------------------------------------------
    # 生命周期
    # ------------------------------------------------------------------
    def _client(self) -> AdminApiClient:
        if self.api is None:
            self.api = AdminApiClient(self.settings.base_url, self.settings.token_file)
        return self.api

    def refresh_all(self) -> None:
        self.refresh_overview()
        self.refresh_tasks()
        self.refresh_approvals()
        self.refresh_history()
        if self._settings_loaded:
            self._load_settings_info()

    def _on_tab_changed(self, _event: object = None) -> None:
        try:
            current = self.notebook.tab(self.notebook.select(), "text")
        except tk.TclError:
            return
        if current == "设置" and not self._settings_loaded:
            self._load_settings_info()

    def _on_close(self) -> None:
        self._closing = True
        try:
            self.destroy()
        except tk.TclError:
            pass


# ----------------------------------------------------------------------
# 入口
# ----------------------------------------------------------------------
def _enable_dpi_awareness() -> None:
    if sys.platform != "win32":
        return
    try:
        import ctypes

        ctypes.windll.shcore.SetProcessDpiAwareness(1)
    except Exception:  # noqa: BLE001
        pass


def _check_connection(settings: ClientSettings) -> int:
    print("客户端配置（脱敏）：")
    print(pretty_json(masked_settings(settings)))
    try:
        client = AdminApiClient(settings.base_url, settings.token_file)
    except ApiError as exc:
        print(f"\n配置错误：{exc.user_message()}")
        return 2
    try:
        health = client.health()
    except ApiError as exc:
        print(f"\n连接失败：{exc.user_message()}")
        return 1
    print("\n连接成功：")
    print(pretty_json(health))
    return 0


def main(argv: list[str] | None = None) -> int:
    parser = argparse.ArgumentParser(description=APP_TITLE)
    parser.add_argument("--config", default=None, help="客户端配置文件路径（默认 client/moments-client.json）")
    parser.add_argument("--check", action="store_true", help="只检查配置与连接，不打开窗口")
    parser.add_argument("--tab", type=int, default=0, help="启动时打开的页签序号（0 概览 / 1 创作 / 2 待审批 / 3 任务 / 4 历史 / 5 设置）")
    args = parser.parse_args(argv)
    config_path = Path(args.config).expanduser() if args.config else None
    try:
        settings = load_settings(config_path)
    except ConfigError as exc:
        print(f"加载客户端配置失败：{exc}")
        return 2
    if args.check:
        return _check_connection(settings)
    _enable_dpi_awareness()
    app = MomentsClientApp(settings, settings.config_path, initial_tab=args.tab)
    app.mainloop()
    return 0


if __name__ == "__main__":
    raise SystemExit(main())
