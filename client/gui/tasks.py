from __future__ import annotations

import tkinter as tk
from tkinter import messagebox, ttk

from client.gui.widgets import (
    clear_tree,
    make_text_area,
    make_tree,
    set_text,
    set_widgets_enabled,
    short_time,
    shorten,
    state_short,
)


class TaskListView:
    def _build_tasks_tab(self) -> None:
        tab = ttk.Frame(self.notebook, padding=8)
        self.notebook.add(tab, text="任务")
        self.tasks_tab = tab

        pane = ttk.Panedwindow(tab, orient="horizontal")
        pane.pack(fill="both", expand=True)
        left = ttk.Frame(pane, padding=(0, 0, 6, 0))
        right = ttk.Frame(pane, padding=(6, 0, 0, 0))
        pane.add(left, weight=2)
        pane.add(right, weight=3)

        left_top = ttk.Frame(left)
        left_top.pack(fill="x")
        self.tasks_refresh_btn = ttk.Button(left_top, text="刷新任务", command=self.refresh_tasks)
        self.tasks_refresh_btn.pack(side="left")
        ttk.Button(left_top, text="查看详情", command=self._reload_selected_task).pack(side="left", padx=(6, 0))

        tree_frame, self.tasks_tree = make_tree(
            left,
            [
                ("task", "任务", 190, "w"),
                ("state", "状态", 120, "w"),
                ("updated", "更新时间", 120, "w"),
            ],
            height=17,
        )
        tree_frame.pack(fill="both", expand=True, pady=(6, 0))
        self.tasks_tree.bind("<<TreeviewSelect>>", self._on_task_select)

        action_bar = ttk.Frame(right)
        action_bar.pack(fill="x")
        action_row_one = ttk.Frame(action_bar)
        action_row_one.pack(fill="x")
        action_row_two = ttk.Frame(action_bar)
        action_row_two.pack(fill="x", pady=(4, 0))
        action_row_three = ttk.Frame(action_bar)
        action_row_three.pack(fill="x", pady=(4, 0))
        self.task_action_widgets: dict[str, ttk.Button] = {}

        def add_action(row: ttk.Frame, key: str, text: str, command) -> None:
            button = ttk.Button(row, text=text, command=command)
            button.pack(side="left", padx=(0, 4))
            self.task_action_widgets[key] = button

        add_action(action_row_one, "compose", "重写并审核", self._action_compose)
        add_action(action_row_one, "review", "只审核", self._action_review)
        add_action(action_row_one, "request_approval", "申请审批", self._action_request_approval)
        add_action(action_row_two, "prepare", "准备朋友圈（不发表）", self._action_prepare)
        add_action(action_row_two, "publish", "发表（需二次确认）", self._action_publish)
        add_action(action_row_three, "cancel", "取消", self._action_cancel)
        add_action(action_row_three, "verify", "核验尝试", self._action_verify)
        add_action(action_row_three, "resolve", "人工核对 UNCERTAIN", self._action_resolve_uncertain)

        self.task_hint_var = tk.StringVar(value="请选择任务")
        ttk.Label(right, textvariable=self.task_hint_var, wraplength=640, justify="left").pack(
            fill="x", pady=(4, 0)
        )

        detail_frame = ttk.LabelFrame(right, text="任务详情（状态 / idea / 草稿 / 素材 / 审批 / attempts）", padding=6)
        detail_frame.pack(fill="both", expand=True, pady=(6, 0))
        detail_frame.rowconfigure(0, weight=1)
        detail_frame.columnconfigure(0, weight=1)
        body, self.task_detail_text = make_text_area(detail_frame, height=20)
        body.grid(row=0, column=0, sticky="nsew")
        set_text(self.task_detail_text, "尚未加载任务详情。")
        self._set_task_actions_enabled(False)

    def _set_task_actions_enabled(self, enabled: bool) -> None:
        for button in self.task_action_widgets.values():
            set_widgets_enabled([button], enabled)

    def refresh_tasks(self) -> None:
        self._submit(
            "tasks",
            lambda: self._client().tasks(100),
            self._on_tasks_success,
            self._on_tasks_error,
            busy_widgets=[self.tasks_refresh_btn],
            busy_message="正在读取任务列表…",
        )

    def _on_tasks_success(self, rows: object) -> None:
        self.task_summaries = rows if isinstance(rows, list) else []
        clear_tree(self.tasks_tree)
        for row in self.task_summaries:
            if not isinstance(row, dict):
                continue
            task = row.get("task") or {}
            task_id = str(task.get("taskId") or "")
            if task_id == "":
                continue
            self.tasks_tree.insert(
                "",
                "end",
                iid=task_id,
                values=(
                    task_id,
                    state_short(task.get("state")),
                    short_time(task.get("updatedAt")),
                ),
            )
        chosen = self.selected_task_id
        if chosen is None or chosen not in [str((row.get("task") or {}).get("taskId")) for row in self.task_summaries if isinstance(row, dict)]:
            chosen = None
            for row in self.task_summaries:
                if isinstance(row, dict) and row.get("task"):
                    chosen = str((row.get("task") or {}).get("taskId"))
                    break
        if chosen is not None:
            self._suppress_selection = True
            try:
                self.tasks_tree.selection_set(chosen)
                self.tasks_tree.see(chosen)
            except tk.TclError:
                pass
            self._suppress_selection = False
            self.selected_task_id = chosen
            self._load_task_detail(chosen)
        else:
            self.selected_task_id = None
            self.task_detail = None
            set_text(self.task_detail_text, "当前没有任务。\n\n可在“创作”页生成草稿并提交审批。")
            self._set_task_actions_enabled(False)
            self.task_hint_var.set("当前没有任务")
        self.set_status(f"任务 {len(self.task_summaries)} 个")

    def _on_tasks_error(self, exc: object) -> None:
        self.task_summaries = []
        clear_tree(self.tasks_tree)
        set_text(self.task_detail_text, f"任务列表加载失败：\n\n{self._user_error(exc)}")
        self._set_task_actions_enabled(False)
        self.task_hint_var.set("任务列表加载失败")
        self.set_status("任务列表加载失败")

    def _on_task_select(self, _event: object = None) -> None:
        if self._suppress_selection:
            return
        selection = self.tasks_tree.selection()
        if not selection:
            return
        task_id = str(selection[0])
        if task_id == self.selected_task_id:
            return
        self.selected_task_id = task_id
        self._load_task_detail(task_id)

    def _reload_selected_task(self) -> None:
        if self.selected_task_id is None:
            messagebox.showwarning("未选择任务", "请先在左侧列表选择任务。")
            return
        self._load_task_detail(self.selected_task_id)

    def _load_task_detail(self, task_id: str) -> None:
        target = task_id

        def work() -> dict[str, object]:
            return self._client().task_detail(target)

        self._submit(
            "task-detail",
            work,
            lambda detail: self._on_task_detail(target, detail),
            lambda exc: self._on_task_detail_error(target, exc),
        )

    def _on_task_detail(self, task_id: str, detail: object) -> None:
        if self.selected_task_id != task_id:
            return
        self.task_detail = detail if isinstance(detail, dict) else {}
        self._render_task_detail(self.task_detail)
        self._update_task_action_states(self.task_detail)

    def _on_task_detail_error(self, task_id: str, exc: object) -> None:
        if self.selected_task_id != task_id:
            return
        self.task_detail = None
        set_text(self.task_detail_text, f"任务详情加载失败：\n\n{self._user_error(exc)}")
        self._set_task_actions_enabled(False)
        self.task_hint_var.set("详情加载失败")
        self.set_status(f"任务详情加载失败：{shorten(self._user_error(exc), 120)}")
