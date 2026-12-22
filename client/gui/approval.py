from __future__ import annotations

import tkinter as tk
from tkinter import messagebox, ttk

from client.api_client import ApiError
from client.gui.widgets import (
    approval_status_text,
    clear_tree,
    local_time,
    make_text_area,
    make_tree,
    set_text,
    short_hash,
    short_time,
    shorten,
)


class ApprovalView:
    def _build_approvals_tab(self) -> None:
        tab = ttk.Frame(self.notebook, padding=8)
        self.notebook.add(tab, text="待审批")
        self.approvals_tab = tab

        pane = ttk.Panedwindow(tab, orient="horizontal")
        pane.pack(fill="both", expand=True)
        left = ttk.Frame(pane, padding=(0, 0, 6, 0))
        right = ttk.Frame(pane, padding=(6, 0, 0, 0))
        pane.add(left, weight=2)
        pane.add(right, weight=3)

        left_top = ttk.Frame(left)
        left_top.pack(fill="x")
        self.approvals_refresh_btn = ttk.Button(left_top, text="刷新待审批", command=self.refresh_approvals)
        self.approvals_refresh_btn.pack(side="left")
        ttk.Label(left_top, text="（批准前请核对正文、哈希与过期时间）").pack(side="left", padx=(8, 0))

        tree_frame, self.approval_tree = make_tree(
            left,
            [
                ("task", "任务", 115, "w"),
                ("summary", "正文摘要", 130, "w"),
                ("hash", "哈希前缀", 85, "w"),
                ("expires", "过期时间", 125, "w"),
            ],
            height=16,
        )
        tree_frame.pack(fill="both", expand=True, pady=(6, 0))
        self.approval_tree.bind("<<TreeviewSelect>>", self._on_approval_select)

        detail_frame = ttk.LabelFrame(right, text="批准的完整内容", padding=6)
        detail_frame.pack(fill="both", expand=True)
        detail_frame.rowconfigure(0, weight=3)
        detail_frame.rowconfigure(1, weight=2)
        detail_frame.columnconfigure(0, weight=1)
        body, self.approval_detail_text = make_text_area(detail_frame, height=10)
        body.grid(row=0, column=0, sticky="nsew")

        thumbs_frame = ttk.LabelFrame(detail_frame, text="图片预览（GET /api/assets/{id}/raw）", padding=6)
        thumbs_frame.grid(row=1, column=0, sticky="nsew", pady=(6, 0))
        self.approval_thumbs = ttk.Frame(thumbs_frame)
        self.approval_thumbs.pack(fill="both", expand=True)
        ttk.Label(
            self.approval_thumbs,
            text="选中一条待审批后加载图片；Pillow 不可用时降级为文字占位。",
        ).pack(anchor="w")

        actions = ttk.Frame(right)
        actions.pack(fill="x", pady=(6, 0))
        self.approve_btn = ttk.Button(actions, text="批准（需二次确认）", command=lambda: self._decide_approval("approve"))
        self.approve_btn.pack(side="left")
        self.reject_btn = ttk.Button(actions, text="拒绝（需二次确认）", command=lambda: self._decide_approval("reject"))
        self.reject_btn.pack(side="left", padx=(6, 0))
        self.approval_hint_var = tk.StringVar(value="未选择审批")
        ttk.Label(actions, textvariable=self.approval_hint_var).pack(side="left", padx=(12, 0))

        set_text(self.approval_detail_text, "尚未加载待审批列表。")

    def refresh_approvals(self) -> None:
        def work() -> list[dict[str, object]]:
            api = self._client()
            approvals = api.approvals()
            rows: list[dict[str, object]] = []
            for approval in approvals[:20]:
                task_id = approval.get("taskId")
                detail: dict[str, object] | None = None
                row_error = ""
                if isinstance(task_id, str) and task_id:
                    try:
                        detail = api.task_detail(task_id)
                    except ApiError as exc:
                        row_error = exc.user_message()
                rows.append({"approval": approval, "detail": detail, "error": row_error})
            return rows

        self._submit(
            "approvals",
            work,
            self._on_approvals_success,
            self._on_approvals_error,
            busy_widgets=[self.approvals_refresh_btn],
            busy_message="正在读取待审批列表…",
        )

    def _on_approvals_success(self, rows: object) -> None:
        self.approval_rows = rows if isinstance(rows, list) else []
        clear_tree(self.approval_tree)
        for row in self.approval_rows:
            approval = row.get("approval") or {}
            detail = row.get("detail") or {}
            draft = (detail.get("draft") if isinstance(detail, dict) else None) or {}
            approval_id = str(approval.get("approvalId") or "")
            if approval_id == "":
                continue
            self.approval_tree.insert(
                "",
                "end",
                iid=approval_id,
                values=(
                    approval.get("taskId") or "—",
                    shorten(draft.get("text"), 36) if isinstance(draft, dict) else "（未加载正文）",
                    short_hash(approval.get("contentHash"), 12),
                    short_time(approval.get("expiresAt")),
                ),
            )
        if not self.approval_rows:
            self.selected_approval_id = None
            set_text(self.approval_detail_text, "当前没有待审批内容。")
            self._clear_thumbnails("当前没有待审批内容。")
            self.approval_hint_var.set("没有待审批")
            self.set_status("待审批列表为空")
            return
        self._suppress_selection = True
        try:
            self.approval_tree.selection_set(str(self.approval_rows[0]["approval"].get("approvalId")))
        except (tk.TclError, KeyError):
            pass
        self._suppress_selection = False
        first = self.approval_rows[0]
        approval_id = str((first.get("approval") or {}).get("approvalId") or "")
        if approval_id:
            self.selected_approval_id = approval_id
            self._render_approval_selection(approval_id)
            self._load_approval_thumbnails(approval_id)
        self.set_status(f"待审批 {len(self.approval_rows)} 条")

    def _on_approvals_error(self, exc: object) -> None:
        self.approval_rows = []
        self.selected_approval_id = None
        clear_tree(self.approval_tree)
        message = self._user_error(exc)
        set_text(self.approval_detail_text, f"待审批列表加载失败：\n\n{message}")
        self._clear_thumbnails("列表加载失败")
        self.approval_hint_var.set("加载失败")
        self.set_status(f"待审批加载失败：{shorten(message, 120)}")

    def _on_approval_select(self, _event: object = None) -> None:
        if self._suppress_selection:
            return
        selection = self.approval_tree.selection()
        if not selection:
            return
        approval_id = str(selection[0])
        if approval_id == self.selected_approval_id:
            return
        self.selected_approval_id = approval_id
        self._render_approval_selection(approval_id)
        self._load_approval_thumbnails(approval_id)

    def _find_approval_row(self, approval_id: str | None) -> dict[str, object] | None:
        if approval_id is None:
            return None
        for row in self.approval_rows:
            approval = row.get("approval")
            if isinstance(approval, dict) and str(approval.get("approvalId")) == approval_id:
                return row
        return None

    def _render_approval_selection(self, approval_id: str) -> None:
        row = self._find_approval_row(approval_id)
        if row is None:
            set_text(self.approval_detail_text, "未找到该审批。请点击“刷新待审批”。")
            return
        approval = row.get("approval") or {}
        detail = row.get("detail") or {}
        draft = (detail.get("draft") if isinstance(detail, dict) else None) or {}
        preview = (detail.get("preview") if isinstance(detail, dict) else None) or {}
        task = (detail.get("task") if isinstance(detail, dict) else None) or {}
        assets = (detail.get("assets") if isinstance(detail, dict) else None) or []

        task_hash = preview.get("contentHash") or task.get("contentHash")
        consistency = "一致"
        if task_hash and approval.get("contentHash") and task_hash != approval.get("contentHash"):
            consistency = "不一致（批准可能失败：CONTENT_CHANGED）"

        lines = [
            f"审批 ID：{approval.get('approvalId', '—')}",
            f"任务：{approval.get('taskId', '—')}",
            f"审批状态：{approval_status_text(approval.get('status'))}",
            f"渠道：{approval.get('channel', '—')}",
            f"可见范围：{approval.get('visibility', '—')}    目标账号：{approval.get('accountId', '—')}",
            f"创建：{local_time(approval.get('createdAt'))}",
            f"过期：{local_time(approval.get('expiresAt'))}",
            "",
            f"内容哈希（完整）：{approval.get('contentHash', '—')}",
            f"素材清单哈希：{approval.get('assetManifestHash', '—')}",
            f"与当前任务内容哈希：{consistency}",
            "",
            "正文：",
            str(draft.get("text") or "（未加载正文）"),
            "",
            f"图片素材：{len(assets)} 个",
        ]
        for asset in assets:
            if isinstance(asset, dict):
                lines.append(
                    f"  · {asset.get('assetId')}  {asset.get('mime')}  "
                    f"{asset.get('width')}x{asset.get('height')}  sha256={short_hash(asset.get('sha256'), 16)}"
                )
        if row.get("error"):
            lines.append("")
            lines.append(f"任务详情加载错误：{row.get('error')}")
        set_text(self.approval_detail_text, "\n".join(lines))
        self.approval_hint_var.set(f"哈希 {short_hash(approval.get('contentHash'))}")

    def _decide_approval(self, action: str) -> None:
        row = self._find_approval_row(self.selected_approval_id)
        if row is None:
            messagebox.showwarning("未选择审批", "请先在左侧列表选择一条待审批内容。")
            return
        approval = row.get("approval") or {}
        detail = row.get("detail") or {}
        draft = (detail.get("draft") if isinstance(detail, dict) else None) or {}
        approval_id = str(approval.get("approvalId") or "")
        content_hash = str(approval.get("contentHash") or "")
        if approval.get("status") != "pending":
            messagebox.showwarning(
                "状态已变化",
                f"该审批当前状态为 {approval_status_text(approval.get('status'))}，不能再批准或拒绝。\n请点击“刷新待审批”。",
            )
            return
        action_zh = "批准" if action == "approve" else "拒绝"
        if action == "approve":
            prompt = (
                f"确认批准该朋友圈审批？\n\n"
                f"任务：{approval.get('taskId')}\n"
                f"正文摘要：{shorten(draft.get('text'), 60)}\n"
                f"可见范围：{approval.get('visibility')}    账号：{approval.get('accountId')}\n"
                f"过期时间：{local_time(approval.get('expiresAt'))}\n\n"
                f"内容哈希（完整）：\n{content_hash}\n\n"
                "批准后这份内容快照被锁定：之后修改正文、图片、可见范围或切换账号"
                "都会导致审批失效（CONTENT_CHANGED），必须重新申请审批。\n\n"
                "该操作会写入审计，无法撤销。确认批准？"
            )
        else:
            prompt = (
                f"确认拒绝该朋友圈审批？\n\n"
                f"任务：{approval.get('taskId')}\n"
                f"正文摘要：{shorten(draft.get('text'), 60)}\n\n"
                "拒绝后任务将进入 CANCELLED，且会写入审计。确认拒绝？"
            )
        if not messagebox.askyesno(f"二次确认：{action_zh}", prompt, icon="warning"):
            return

        def work() -> dict[str, object]:
            api = self._client()
            return api.approve(approval_id) if action == "approve" else api.reject(approval_id)

        def on_success(_result: object) -> None:
            self.set_status(f"已{action_zh}审批 {approval_id}")
            messagebox.showinfo("操作成功", f"已{action_zh}审批 {approval_id}。")
            self.refresh_approvals()
            self.refresh_tasks()
            self.refresh_overview()

        self._submit(
            "approval-action",
            work,
            on_success,
            lambda exc: self._action_failed(action_zh, exc),
            busy_widgets=[self.approve_btn, self.reject_btn, self.approvals_refresh_btn],
            busy_message=f"正在{action_zh}审批…",
        )
