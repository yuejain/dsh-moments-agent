from __future__ import annotations

import tkinter as tk
from tkinter import messagebox, ttk

from client.gui.widgets import (
    SOURCE_TYPE_OPTIONS,
    local_time,
    make_text_area,
    set_text,
    state_text,
)


class CreateView:
    def _build_create_tab(self) -> None:
        tab = ttk.Frame(self.notebook, padding=8)
        self.notebook.add(tab, text="创作")
        self.create_tab = tab

        form = ttk.LabelFrame(tab, text="创作参数（全部可选，留空由 Agent 自主决策）", padding=8)
        form.pack(fill="x")
        form.columnconfigure(1, weight=3)
        form.columnconfigure(3, weight=2)

        ttk.Label(form, text="主题：").grid(row=0, column=0, sticky="e", padx=(0, 4), pady=3)
        self.create_topic_var = tk.StringVar()
        ttk.Entry(form, textvariable=self.create_topic_var).grid(row=0, column=1, sticky="ew", pady=3)
        ttk.Label(form, text="来源类型：").grid(row=0, column=2, sticky="e", padx=(12, 4), pady=3)
        self.create_source_var = tk.StringVar(value=SOURCE_TYPE_OPTIONS[0][0])
        ttk.Combobox(
            form,
            textvariable=self.create_source_var,
            values=[label for label, _value in SOURCE_TYPE_OPTIONS],
            state="readonly",
            width=28,
        ).grid(row=0, column=3, sticky="w", pady=3)

        ttk.Label(form, text="来源依据：").grid(row=1, column=0, sticky="ne", padx=(0, 4), pady=3)
        evidence_frame = ttk.Frame(form)
        evidence_frame.grid(row=1, column=1, columnspan=3, sticky="ew", pady=3)
        evidence_frame.columnconfigure(0, weight=1)
        self.create_evidence_text = tk.Text(
            evidence_frame, height=3, wrap="word", font=("Microsoft YaHei UI", 9), padx=4, pady=3
        )
        evidence_scroll = ttk.Scrollbar(evidence_frame, orient="vertical", command=self.create_evidence_text.yview)
        self.create_evidence_text.configure(yscrollcommand=evidence_scroll.set)
        self.create_evidence_text.grid(row=0, column=0, sticky="ew")
        evidence_scroll.grid(row=0, column=1, sticky="ns")

        ttk.Label(form, text="创作动机：").grid(row=2, column=0, sticky="e", padx=(0, 4), pady=3)
        self.create_motivation_var = tk.StringVar()
        ttk.Entry(form, textvariable=self.create_motivation_var).grid(
            row=2, column=1, columnspan=3, sticky="ew", pady=3
        )

        actions = ttk.Frame(tab)
        actions.pack(fill="x", pady=(8, 4))
        self.create_generate_btn = ttk.Button(
            actions, text="生成草稿并提交审批", command=self._generate_draft
        )
        self.create_generate_btn.pack(side="left")
        self.create_clear_btn = ttk.Button(actions, text="清空", command=self._clear_create_form)
        self.create_clear_btn.pack(side="left", padx=(6, 0))
        self.create_progress = ttk.Progressbar(actions, mode="indeterminate", length=160)
        self.create_progress.pack(side="left", padx=(12, 0))
        self.create_status_var = tk.StringVar(value="")
        ttk.Label(actions, textvariable=self.create_status_var).pack(side="left", padx=(12, 0))

        result_frame = ttk.LabelFrame(tab, text="结果（silent 原因 / 草稿正文 / 审核 / 审批 ID）", padding=6)
        result_frame.pack(fill="both", expand=True, pady=(4, 0))
        result_frame.rowconfigure(0, weight=1)
        result_frame.columnconfigure(0, weight=1)
        result_body, self.create_result_text = make_text_area(result_frame, height=18)
        result_body.grid(row=0, column=0, sticky="nsew")
        set_text(
            self.create_result_text,
            "点击“生成草稿并提交审批”后，客户端会调用 POST /api/workflow/draft：\n"
            "选题 → 文案 → 审核 → 申请审批（不会准备或发表）。\n\n"
            "长任务在后台线程执行，窗口不会冻结；模型调用通常需要 30~120 秒。",
        )

    def _clear_create_form(self) -> None:
        self.create_topic_var.set("")
        self.create_motivation_var.set("")
        self.create_source_var.set(SOURCE_TYPE_OPTIONS[0][0])
        self.create_evidence_text.delete("1.0", "end")
        set_text(self.create_result_text, "已清空输入。")

    def _selected_source_type(self) -> str:
        label = self.create_source_var.get()
        for option_label, value in SOURCE_TYPE_OPTIONS:
            if option_label == label:
                return value
        return ""

    def _generate_draft(self) -> None:
        if not messagebox.askyesno(
            "确认生成",
            "将调用模型生成一条朋友圈草稿并自动提交审批（只生成候选内容，不会准备或发表）。\n\n"
            "这可能会产生一次真实模型调用，通常需要 30~120 秒。继续？",
            icon="question",
        ):
            return
        topic = self.create_topic_var.get().strip()
        motivation = self.create_motivation_var.get().strip()
        evidence = self.create_evidence_text.get("1.0", "end").strip()
        source_type = self._selected_source_type()

        def work() -> dict[str, object]:
            return self._client().workflow_draft(
                topic=topic or None,
                source_type=source_type or None,
                source_evidence=evidence or None,
                motivation=motivation or None,
            )

        self.create_progress.start(12)
        self.create_status_var.set("生成中…（模型调用 30~120 秒，请勿关闭窗口）")
        self.set_status("正在生成草稿并提交审批…")
        submitted = self._submit(
            "create",
            work,
            self._on_create_success,
            self._on_create_error,
            busy_widgets=[self.create_generate_btn, self.create_clear_btn],
            on_finish=self._finish_create,
        )
        if not submitted:
            self.create_progress.stop()
            self.create_status_var.set("已有生成任务在进行，请稍候…")

    def _finish_create(self) -> None:
        self.create_progress.stop()
        self.create_status_var.set("")

    def _on_create_success(self, data: object) -> None:
        payload = data if isinstance(data, dict) else {}
        if payload.get("silent"):
            reason = payload.get("reason") or "模型判断没有值得表达的内容"
            text = f"模型选择沉默（未创建任务）：\n\n{reason}"
            set_text(self.create_result_text, text)
            self.set_status("模型选择沉默，未创建任务")
            messagebox.showinfo("本次没有创作任务", f"模型选择沉默：\n\n{reason}")
            return

        task_id = payload.get("taskId") or "—"
        review = payload.get("review") or {}
        approval = payload.get("approval") or {}
        detail = payload.get("detail") or {}
        draft = (detail.get("draft") if isinstance(detail, dict) else None) or {}
        idea = (detail.get("idea") if isinstance(detail, dict) else None) or {}

        lines = [
            f"任务：{task_id}",
            f"状态：{state_text((detail.get('task') or {}).get('state') if isinstance(detail, dict) else None)}",
            f"审核：{'通过' if review.get('passed') else '未通过'}",
        ]
        notes = review.get("notes")
        if isinstance(notes, list) and notes:
            lines.append("审核备注：")
            for note in notes:
                lines.append(f"  · {note}")
        flags = review.get("flags")
        if isinstance(flags, list) and flags:
            lines.append(f"风险标记：{', '.join(str(item) for item in flags)}")
        if isinstance(approval, dict) and approval:
            approval_record = approval.get("approval") or {}
            lines.append(f"审批 ID：{approval_record.get('approvalId', '—')}")
            lines.append(f"审批过期：{local_time(approval_record.get('expiresAt'))}")
            lines.append(f"审批通知已发送：{'是' if approval.get('delivered') else '否'}")
        else:
            lines.append("审批：未创建（审核未通过，或后端要求先人工处理）")
        topic = idea.get("topic") if isinstance(idea, dict) else None
        if topic:
            lines.append(f"主题：{topic}")
        lines.append("")
        lines.append("草稿正文：")
        lines.append(str(draft.get("text") or "（暂无草稿）"))
        set_text(self.create_result_text, "\n".join(lines))

        self.set_status(f"草稿已生成并提交审批：{task_id}")
        self.refresh_tasks()
        self.refresh_approvals()
        self.refresh_overview()
        messagebox.showinfo(
            "创作完成",
            f"任务 {task_id}\n"
            f"审核：{'通过' if review.get('passed') else '未通过'}\n"
            + (
                f"审批 ID：{(approval.get('approval') or {}).get('approvalId')}\n"
                if isinstance(approval, dict) and approval
                else "审批：未创建\n"
            )
            + "\n请在“待审批”或“任务”页确认内容。",
        )

    def _on_create_error(self, exc: object) -> None:
        self.create_progress.stop()
        self.create_status_var.set("生成失败")
        message = self._user_error(exc)
        set_text(self.create_result_text, f"生成失败：\n\n{message}")
        self._action_failed("生成草稿", exc)
