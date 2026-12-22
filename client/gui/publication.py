from __future__ import annotations

import tkinter as tk
from tkinter import messagebox, ttk

from client.gui.widgets import attempt_state_text, local_time, short_hash, state_text


class PublicationActions:
    def _action_publish(self) -> None:
        task_id = self._current_task_id()
        if task_id is None:
            messagebox.showwarning("未选择任务", "请先在左侧列表选择任务。")
            return
        detail = self.task_detail or {}
        task = detail.get("task") or {}
        preview = detail.get("preview") or {}
        content_hash = task.get("contentHash") or (preview.get("contentHash") if isinstance(preview, dict) else None) or "—"
        approval_id = task.get("approvalId") or ""
        control = (self.status or {}).get("control") or {}
        publish_mode = (control.get("publishMode") if isinstance(control, dict) else None) or (self.health or {}).get(
            "publishMode"
        ) or "—"
        first = messagebox.askyesno(
            "二次确认：发表到微信朋友圈",
            f"你正在尝试真实发表一条朋友圈。\n\n"
            f"任务：{task_id}\n"
            f"当前状态：{state_text(task.get('state'))}\n"
            f"当前发布模式：{publish_mode}\n\n"
            f"内容哈希：\n{content_hash}\n\n"
            "后端只有在“发布模式 APPROVAL_REQUIRED + 有效一次性审批 + 桌面执行器允许发表 + "
            "账号/版本/桌面状态全部通过”时才会真正点击发表；默认 PREPARE_ONLY 会返回 "
            "PUBLISH_MODE_DISABLED 并且不会发表。\n\n继续？",
            icon="warning",
        )
        if not first:
            return
        second = messagebox.askyesno(
            "最终确认：马上调用发表接口",
            f"请最后一次确认：\n\n任务 {task_id}\n内容哈希：{short_hash(content_hash, 32)}…\n\n"
            "点击“是”后客户端会调用 POST /api/tasks/{taskId}/publish。\n"
            "若返回 PUBLISH_MODE_DISABLED 或任何错误码，客户端只展示结果，绝不静默重试。\n\n确定继续？",
            icon="warning",
        )
        if not second:
            return

        def work() -> dict[str, object]:
            return self._client().publish(task_id, approval_id or None)

        self._submit(
            "task-action",
            work,
            self._on_publish_success,
            lambda exc: self._action_failed("发表", exc),
            busy_widgets=list(self.task_action_widgets.values()) + [self.tasks_refresh_btn],
            busy_message="正在调用发表接口…（最长约 180 秒）",
            on_finish=self._reapply_task_action_states,
        )

    def _on_publish_success(self, data: object) -> None:
        payload = data if isinstance(data, dict) else {}
        uncertain = bool(payload.get("uncertain"))
        message = str(payload.get("message") or "")
        lines = [
            f"submitted：{payload.get('submitted')}",
            f"verified：{payload.get('verified')}",
            f"uncertain：{uncertain}",
        ]
        for line in message.splitlines() if message else []:
            lines.append(line)
        lines.append("")
        if uncertain:
            lines.append("已点击发表但无法确认结果（UNCERTAIN）：禁止自动重试。请先“核验尝试”或人工核对朋友圈。")
            self.set_status("发表结果不确定（UNCERTAIN）")
            messagebox.showwarning("结果不确定（UNCERTAIN）", "\n".join(lines))
        else:
            lines.append("提醒：只有 verified=true 才表示核验成功；uncertain 时不要重复发表。")
            self.set_status("发表接口调用完成")
            messagebox.showinfo("发表结果", "\n".join(lines))
        self._task_action_success_refresh()
        self.refresh_history()

    def _action_verify(self) -> None:
        detail = self.task_detail or {}
        attempts = detail.get("attempts") or []
        if not isinstance(attempts, list) or not attempts:
            messagebox.showinfo("没有尝试", "当前任务没有发布尝试记录，无法核验。")
            return
        attempt = attempts[-1]
        attempt_id = str((attempt or {}).get("attemptId") or "")
        state = (attempt or {}).get("state")
        if attempt_id == "":
            messagebox.showwarning("缺少 attemptId", "最新尝试缺少 attemptId，无法核验。")
            return
        if not messagebox.askyesno(
            "二次确认：核验发布尝试",
            f"将对尝试 {attempt_id}\n当前状态：{attempt_state_text(state)}\n\n"
            "核验调用 POST /api/attempts/{attemptId}/verify，只读取真实结果，不会重试发表。继续？",
            icon="question",
        ):
            return

        def work() -> dict[str, object]:
            return self._client().verify_attempt(attempt_id)

        self._submit(
            "verify",
            work,
            self._on_verify_success,
            lambda exc: self._action_failed("核验尝试", exc),
            busy_widgets=list(self.task_action_widgets.values()),
            busy_message="正在核验发布尝试…",
            on_finish=self._reapply_task_action_states,
        )

    def _on_verify_success(self, data: object) -> None:
        payload = data if isinstance(data, dict) else {}
        attempt = payload.get("attempt") or {}
        verification = payload.get("verification") or {}
        task = payload.get("task") or {}
        notes = verification.get("notes") if isinstance(verification, dict) else None
        lines = [
            f"尝试：{attempt.get('attemptId', '—')}",
            f"尝试状态：{attempt_state_text(attempt.get('state'))}",
            f"核验通过：{verification.get('verified') if isinstance(verification, dict) else '—'}",
            f"核验方式：{verification.get('method') if isinstance(verification, dict) else '—'}",
            f"发表时间：{local_time(verification.get('publishedAt')) if isinstance(verification, dict) else '—'}",
            f"任务状态：{state_text(task.get('state'))}",
        ]
        if isinstance(notes, list):
            for note in notes:
                lines.append(f"  · {note}")
        self.set_status(f"核验完成：verified={verification.get('verified') if isinstance(verification, dict) else '—'}")
        messagebox.showinfo("核验结果", "\n".join(lines))
        self._task_action_success_refresh()
        self.refresh_history()

    def _action_resolve_uncertain(self) -> None:
        detail = self.task_detail or {}
        attempts = detail.get("attempts") or []
        latest = attempts[-1] if isinstance(attempts, list) and attempts else None
        attempt_id = str((latest or {}).get("attemptId") or "")
        if attempt_id == "" or str((latest or {}).get("state")) != "UNCERTAIN":
            messagebox.showinfo("无需人工核对", "最新发布尝试不是 UNCERTAIN。")
            return
        resolution, note = self._ask_manual_resolution(attempt_id)
        if resolution is None:
            return
        if not messagebox.askyesno(
            "二次确认：人工核对 UNCERTAIN",
            f"确认将该尝试标记为 {resolution}？\n\n"
            f"尝试：{attempt_id}\n说明：{note or '（无）'}\n\n"
            "该操作会写入审计，且不可撤销。只有你在微信朋友圈人工确认后才能这样操作。继续？",
            icon="warning",
        ):
            return

        def work() -> dict[str, object]:
            return self._client().resolve_uncertain(attempt_id, resolution, note or "所有者在本机客户端人工核对朋友圈")

        self._submit(
            "verify",
            work,
            lambda result: self._on_resolve_success(result, resolution),
            lambda exc: self._action_failed("人工核对", exc),
            busy_widgets=list(self.task_action_widgets.values()),
            busy_message="正在提交人工核对结果…",
            on_finish=self._reapply_task_action_states,
        )

    def _on_resolve_success(self, _result: object, resolution: str) -> None:
        self.set_status(f"人工核对已提交：{resolution}")
        messagebox.showinfo("已提交", f"人工核对结果已提交：{resolution}")
        self._task_action_success_refresh()

    def _ask_manual_resolution(self, attempt_id: str) -> tuple[str | None, str]:
        dialog = tk.Toplevel(self)
        dialog.title("人工核对 UNCERTAIN")
        dialog.transient(self)
        dialog.resizable(False, False)
        dialog.grab_set()
        frame = ttk.Frame(dialog, padding=14)
        frame.pack(fill="both", expand=True)
        ttk.Label(
            frame,
            text=(
                f"尝试：{attempt_id}\n\n"
                "请先打开微信朋友圈，人工确认这次发表是否已经成功。\n"
                "UNCERTAIN 禁止自动重试；确认后才可在此收敛。"
            ),
            wraplength=460,
            justify="left",
        ).pack(anchor="w")
        ttk.Label(frame, text="核对说明（会写入审计）：").pack(anchor="w", pady=(10, 2))
        note_var = tk.StringVar(value="已人工核对微信朋友圈")
        ttk.Entry(frame, textvariable=note_var, width=56).pack(fill="x")
        result: dict[str, str | None] = {"value": None}
        buttons = ttk.Frame(frame)
        buttons.pack(fill="x", pady=(12, 0))

        def finish(value: str) -> None:
            result["value"] = value
            dialog.destroy()

        ttk.Button(buttons, text="确认已发布（PUBLISHED）", command=lambda: finish("PUBLISHED")).pack(side="left")
        ttk.Button(buttons, text="确认未发布（FAILED）", command=lambda: finish("FAILED")).pack(side="left", padx=6)
        ttk.Button(buttons, text="取消", command=dialog.destroy).pack(side="right")
        dialog.wait_window()
        return result["value"], note_var.get().strip()
