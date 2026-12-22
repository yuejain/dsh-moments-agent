from __future__ import annotations

from tkinter import ttk

from client.gui.widgets import (
    adapter_status_text,
    local_time,
    make_text_area,
    set_text,
    shorten,
)


class OverviewView:
    def _build_overview_tab(self) -> None:
        tab = ttk.Frame(self.notebook, padding=8)
        self.notebook.add(tab, text="概览")
        self.overview_tab = tab

        top = ttk.Frame(tab)
        top.pack(fill="x")
        ttk.Button(top, text="刷新概览", command=self.refresh_overview).pack(side="left")
        ttk.Button(top, text="刷新全部", command=self.refresh_all).pack(side="left", padx=(6, 0))
        self.overview_hint = ttk.Label(top, text="连接状态：—")
        self.overview_hint.pack(side="right")

        body = ttk.Frame(tab)
        body.pack(fill="both", expand=True, pady=(6, 0))
        body.columnconfigure(0, weight=3)
        body.columnconfigure(1, weight=2)
        body.rowconfigure(0, weight=1)

        health_frame = ttk.LabelFrame(body, text="系统健康（/api/health）", padding=6)
        health_frame.grid(row=0, column=0, sticky="nsew", padx=(0, 6))
        health_frame.rowconfigure(0, weight=1)
        health_frame.columnconfigure(0, weight=1)
        health_body, self.overview_health_text = make_text_area(health_frame, height=18)
        health_body.grid(row=0, column=0, sticky="nsew")

        right = ttk.Frame(body)
        right.grid(row=0, column=1, sticky="nsew")
        right.columnconfigure(0, weight=1)
        right.rowconfigure(0, weight=1)
        right.rowconfigure(1, weight=1)

        control_frame = ttk.LabelFrame(right, text="控制、账号与调度（/api/status）", padding=6)
        control_frame.grid(row=0, column=0, sticky="nsew", pady=(0, 6))
        control_frame.rowconfigure(0, weight=1)
        control_frame.columnconfigure(0, weight=1)
        control_body, self.overview_control_text = make_text_area(control_frame, height=9)
        control_body.grid(row=0, column=0, sticky="nsew")

        counts_frame = ttk.LabelFrame(right, text="任务计数与待审批", padding=6)
        counts_frame.grid(row=1, column=0, sticky="nsew")
        counts_frame.rowconfigure(0, weight=1)
        counts_frame.columnconfigure(0, weight=1)
        counts_body, self.overview_counts_text = make_text_area(counts_frame, height=9)
        counts_body.grid(row=0, column=0, sticky="nsew")

        set_text(self.overview_health_text, "尚未加载：点击“刷新概览”。")
        set_text(self.overview_control_text, "尚未加载。")
        set_text(self.overview_counts_text, "尚未加载。")

    def refresh_overview(self) -> None:
        def work() -> dict[str, object]:
            api = self._client()
            return {"health": api.health(), "status": api.status()}

        submitted = self._submit(
            "overview",
            work,
            self._on_overview_success,
            self._on_overview_error,
            busy_message="正在读取 health / status…",
        )
        if submitted and self.health is None:
            self._set_connection("loading", "连接中…")

    def _on_overview_success(self, data: object) -> None:
        payload = data if isinstance(data, dict) else {}
        self.health = payload.get("health") if isinstance(payload.get("health"), dict) else {}
        self.status = payload.get("status") if isinstance(payload.get("status"), dict) else {}
        self._render_topbar()
        self._render_overview()
        checked = (self.health or {}).get("checkedAt")
        self.set_status(f"已刷新（{local_time(checked)}）：连接正常")

    def _on_overview_error(self, exc: object) -> None:
        health = self.health or {}
        self._set_connection("error", "连接失败")
        self.overview_hint.configure(text="连接失败")
        message = self._user_error(exc)
        set_text(self.overview_health_text, f"无法读取系统健康信息。\n\n{message}")
        set_text(self.overview_control_text, "无法读取控制状态。")
        set_text(self.overview_counts_text, "无法读取任务计数。")
        self.set_status(f"连接失败：{shorten(message, 160)}")

    def _render_overview(self) -> None:
        health = self.health or {}
        status = self.status or {}
        control = status.get("control") or {}

        lines = [
            f"插件：{health.get('plugin', '—')}  v{health.get('version', '—')}",
            f"DSH：{health.get('dshVersion') or '—'}",
            f"数据库：{health.get('database', '—')}",
            f"检查时间：{local_time(health.get('checkedAt'))}",
            "",
        ]
        for key, label in (
            ("llm", "LLM"),
            ("wechatAgent", "WeChatAgent"),
            ("desktopExecutor", "桌面执行器"),
            ("images", "图像 Provider"),
        ):
            adapter = health.get(key)
            if isinstance(adapter, dict):
                lines.append(f"{label}：{adapter_status_text(adapter.get('status'))}")
                detail = adapter.get("message")
                if detail:
                    lines.append(f"    {detail}")
                details = adapter.get("details")
                if isinstance(details, dict):
                    notable = []
                    for field in ("version", "wechatVersion", "uiaAvailable", "allowPublish", "mode"):
                        if field in details and details[field] not in (None, ""):
                            notable.append(f"{field}={details[field]}")
                    if notable:
                        lines.append("    " + "，".join(notable))
            else:
                lines.append(f"{label}：—")
        lines.append("")
        lines.append(f"整体状态：{'正常' if health.get('ok') else '降级/不可用'}")
        set_text(self.overview_health_text, "\n".join(lines))

        control_lines = [
            f"连接：{'已连接' if health else '—'}",
            f"当前账号：{status.get('accountId') or '—'}",
            f"暂停：{'是' if control.get('paused', health.get('paused')) else '否'}"
            + (f"（原因：{control.get('pauseReason')}）" if control.get("pauseReason") else ""),
            f"Kill Switch：{'开启' if control.get('killSwitch', health.get('killSwitch')) else '关闭'}",
            f"发布模式：{control.get('publishMode') or health.get('publishMode') or '—'}",
            f"生效发布模式：{control.get('effectivePublishMode') or '—'}",
            f"调度：{'启用' if control.get('scheduleEnabled', health.get('scheduleEnabled')) else '关闭'}",
            f"所有者通道：{control.get('ownerChannel') or '—'}",
        ]
        set_text(self.overview_control_text, "\n".join(control_lines))

        counts = health.get("counts")
        count_lines = []
        if isinstance(counts, dict) and counts:
            for key in sorted(counts.keys()):
                count_lines.append(f"{key}：{counts[key]}")
        else:
            count_lines.append("（无任务计数）")
        pending = status.get("pendingApprovals")
        open_tasks = status.get("openTasks")
        count_lines.append("")
        count_lines.append(f"待审批：{len(pending) if isinstance(pending, list) else 0} 条")
        count_lines.append(f"未结束任务：{len(open_tasks) if isinstance(open_tasks, list) else 0} 个")
        set_text(self.overview_counts_text, "\n".join(count_lines))
        self.overview_hint.configure(
            text=f"发布模式：{control.get('effectivePublishMode') or health.get('publishMode') or '—'}"
        )
