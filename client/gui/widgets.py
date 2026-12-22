"""Shared view labels, formatting, widgets and async jobs."""

from __future__ import annotations

import json
import queue
import threading
import tkinter as tk
import traceback
from datetime import datetime, timezone
from tkinter import ttk


APP_TITLE = "DSH Moments Agent 管理客户端"
JOB_POLL_MS = 90
KILL_SWITCH_WARNING = (
    "Kill Switch 会阻止所有新的创作、准备与发表操作，并持久化到数据库。\n"
    "只有确认需要停机维护时才启用。"
)

STATE_ZH = {
    "IDEA_CREATED": "已选题",
    "DRAFTING": "写稿中",
    "DRAFT_READY": "草稿就绪",
    "IMAGE_REQUIRED": "需要配图",
    "IMAGE_PENDING": "配图等待中",
    "IMAGE_READY": "配图就绪",
    "REVIEWING": "审核中",
    "READY_FOR_APPROVAL": "待审批",
    "APPROVED": "已批准",
    "QUEUED": "排队中",
    "PREPARING": "准备中",
    "PREPARED": "已准备",
    "PUBLISHING": "发表中",
    "PUBLISHED": "已发表",
    "UNCERTAIN": "结果不确定",
    "FAILED": "失败",
    "CANCELLED": "已取消",
    "EXPIRED": "已过期",
}

ATTEMPT_STATE_ZH = {
    "PLANNED": "已计划",
    "PREPARING": "准备中",
    "PREPARED": "已准备",
    "PUBLISHING": "发表中",
    "PUBLISHED": "已发表",
    "UNCERTAIN": "结果不确定",
    "VERIFIED": "已核验",
    "FAILED": "失败",
    "CANCELLED": "已取消",
}

APPROVAL_STATUS_ZH = {
    "pending": "待审批",
    "approved": "已批准",
    "rejected": "已拒绝",
    "expired": "已过期",
    "consumed": "已核销",
    "superseded": "已失效",
}

ADAPTER_STATUS_ZH = {
    "ok": "正常",
    "degraded": "降级",
    "unavailable": "不可用",
    "not_configured": "未配置",
    "not_tested": "未测试",
}

SOURCE_TYPE_OPTIONS: list[tuple[str, str]] = [
    ("自动判断（推荐）", ""),
    ("所有者主题 owner_topic", "owner_topic"),
    ("收藏观点 saved_opinion", "saved_opinion"),
    ("公开新闻 public_news", "public_news"),
    ("所有者文章 owner_article", "owner_article"),
    ("所有者图片 owner_image", "owner_image"),
    ("书评 book_review", "book_review"),
    ("影评 film_review", "film_review"),
    ("科学思考 science_reflection", "science_reflection"),
    ("历史延伸 history_extension", "history_extension"),
    ("创作表达 creative_expression", "creative_expression"),
    ("聊天信号 chat_signal", "chat_signal"),
    ("手动 manual", "manual"),
]

TERMINAL_STATES = {"PUBLISHED", "FAILED", "CANCELLED", "EXPIRED"}


# ----------------------------------------------------------------------
# 格式化与通用小工具
# ----------------------------------------------------------------------
def state_text(state: object) -> str:
    value = "" if state is None else str(state)
    if value == "":
        return "—"
    zh = STATE_ZH.get(value)
    return f"{value}（{zh}）" if zh else value


def state_short(state: object) -> str:
    """列表里用中文状态名，详情里用 state_text（含英文状态码）。"""
    value = "" if state is None else str(state)
    if value == "":
        return "—"
    return STATE_ZH.get(value, value)


def attempt_state_text(state: object) -> str:
    value = "" if state is None else str(state)
    if value == "":
        return "—"
    zh = ATTEMPT_STATE_ZH.get(value)
    return f"{value}（{zh}）" if zh else value


def approval_status_text(status: object) -> str:
    value = "" if status is None else str(status)
    zh = APPROVAL_STATUS_ZH.get(value)
    return f"{value}（{zh}）" if zh else value


def adapter_status_text(status: object) -> str:
    value = "" if status is None else str(status)
    zh = ADAPTER_STATUS_ZH.get(value)
    return f"{value}（{zh}）" if zh else value


def local_time(value: object) -> str:
    if value is None or value == "":
        return "—"
    text = str(value)
    try:
        parsed = datetime.fromisoformat(text.replace("Z", "+00:00"))
    except ValueError:
        return text
    if parsed.tzinfo is None:
        parsed = parsed.replace(tzinfo=timezone.utc)
    try:
        return parsed.astimezone().strftime("%Y-%m-%d %H:%M:%S")
    except (OverflowError, OSError):
        return text


def shorten(value: object, length: int = 40) -> str:
    text = "" if value is None else str(value).replace("\r", " ").replace("\n", " ").strip()
    return text if len(text) <= length else text[:length] + "…"


def short_time(value: object) -> str:
    """列表里用紧凑时间（月-日 时:分），详情里仍用完整本地时间。"""
    parsed = local_time(value)
    if parsed == "—":
        return parsed
    try:
        return datetime.strptime(parsed, "%Y-%m-%d %H:%M:%S").strftime("%m-%d %H:%M")
    except (ValueError, TypeError):
        return parsed


def short_hash(value: object, length: int = 12) -> str:
    text = "" if value is None else str(value)
    return text[:length] if text else "—"


def pretty_json(value: object) -> str:
    try:
        return json.dumps(value, ensure_ascii=False, indent=2)
    except (TypeError, ValueError):
        return str(value)


def make_text_area(parent: tk.Misc, *, height: int = 8, width: int = 20) -> tuple[ttk.Frame, tk.Text]:
    frame = ttk.Frame(parent)
    text = tk.Text(
        frame,
        height=height,
        width=width,
        wrap="word",
        borderwidth=1,
        relief="solid",
        font=("Microsoft YaHei UI", 9),
        padx=6,
        pady=4,
    )
    scroll = ttk.Scrollbar(frame, orient="vertical", command=text.yview)
    text.configure(yscrollcommand=scroll.set)
    text.grid(row=0, column=0, sticky="nsew")
    scroll.grid(row=0, column=1, sticky="ns")
    frame.rowconfigure(0, weight=1)
    frame.columnconfigure(0, weight=1)
    text.configure(state="disabled")
    return frame, text


def set_text(widget: tk.Text, content: object) -> None:
    widget.configure(state="normal")
    widget.delete("1.0", "end")
    widget.insert("1.0", "" if content is None else str(content))
    widget.see("1.0")
    widget.yview_moveto(0.0)
    widget.configure(state="disabled")


def make_tree(
    parent: tk.Misc,
    columns: list[tuple[str, str, int, str]],
    *,
    height: int = 12,
) -> tuple[ttk.Frame, ttk.Treeview]:
    frame = ttk.Frame(parent)
    keys = [item[0] for item in columns]
    tree = ttk.Treeview(frame, columns=keys, show="headings", height=height, selectmode="browse")
    for key, title, width, anchor in columns:
        tree.heading(key, text=title)
        tree.column(key, width=width, anchor=anchor, stretch=False)
    vertical = ttk.Scrollbar(frame, orient="vertical", command=tree.yview)
    horizontal = ttk.Scrollbar(frame, orient="horizontal", command=tree.xview)
    tree.configure(yscrollcommand=vertical.set, xscrollcommand=horizontal.set)
    tree.grid(row=0, column=0, sticky="nsew")
    vertical.grid(row=0, column=1, sticky="ns")
    horizontal.grid(row=1, column=0, sticky="ew")
    frame.rowconfigure(0, weight=1)
    frame.columnconfigure(0, weight=1)
    return frame, tree


def clear_tree(tree: ttk.Treeview) -> None:
    for item in tree.get_children():
        tree.delete(item)


def set_widgets_enabled(widgets: list[tk.Misc], enabled: bool) -> None:
    for widget in widgets:
        try:
            if widget.winfo_class().startswith("T"):
                widget.state(["!disabled"] if enabled else ["disabled"])
            else:
                widget.configure(state="normal" if enabled else "disabled")
        except tk.TclError:
            pass


# ----------------------------------------------------------------------
# 后台任务：工作线程只做网络/IO，结果通过 queue 回到主线程
# ----------------------------------------------------------------------
class AsyncJobs:
    """把耗时 API 调用放到后台线程，结果用 ``after`` 轮询回主线程。"""

    def __init__(self, root: tk.Misc, error_handler) -> None:
        self.root = root
        self.error_handler = error_handler
        self._queue: queue.Queue[tuple[str, bool, object]] = queue.Queue()
        self._callbacks: dict[str, tuple[object, object, object]] = {}
        self._running: set[str] = set()
        self.root.after(JOB_POLL_MS, self._poll)

    @property
    def running(self) -> set[str]:
        return set(self._running)

    def submit(self, job_id: str, work, on_success, on_error=None, on_finish=None) -> bool:
        if job_id in self._running:
            return False
        self._running.add(job_id)
        self._callbacks[job_id] = (on_success, on_error, on_finish)

        def runner() -> None:
            try:
                result = work()
            except BaseException as exc:  # noqa: BLE001 - 统一交给 UI 处理
                self._queue.put((job_id, False, exc))
            else:
                self._queue.put((job_id, True, result))

        threading.Thread(target=runner, name=f"moments-client-{job_id}", daemon=True).start()
        return True

    def _poll(self) -> None:
        try:
            while True:
                job_id, ok, payload = self._queue.get_nowait()
                self._running.discard(job_id)
                on_success, on_error, on_finish = self._callbacks.pop(job_id, (None, None, None))
                try:
                    if ok:
                        if on_success is not None:
                            on_success(payload)  # type: ignore[operator]
                    else:
                        if on_error is not None:
                            on_error(payload)  # type: ignore[operator]
                        else:
                            self.error_handler(job_id, payload)
                except Exception:  # noqa: BLE001
                    traceback.print_exc()
                    self.error_handler(job_id, RuntimeError("界面回调异常（详情见控制台）"))
                finally:
                    if on_finish is not None:
                        try:
                            on_finish()  # type: ignore[operator]
                        except Exception:  # noqa: BLE001
                            traceback.print_exc()
        except queue.Empty:
            pass
        try:
            self.root.after(JOB_POLL_MS, self._poll)
        except tk.TclError:
            # 窗口已关闭
            pass
