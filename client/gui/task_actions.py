from __future__ import annotations

from tkinter import messagebox

from client.gui.widgets import local_time, state_text


class TaskActions:
    def _current_task_id(self) -> str | None:
        if self.selected_task_id:
            return self.selected_task_id
        return None

    def _task_action_work(self, action: str, task_id: str):
        api = self._client()
        if action == "compose":
            return lambda: api.compose(task_id)
        if action == "review":
            return lambda: api.review(task_id)
        if action == "request_approval":
            return lambda: api.request_approval(task_id)
        if action == "prepare":
            return lambda: api.prepare(task_id)
        if action == "cancel":
            return lambda: api.cancel(task_id)
        raise ValueError(action)

    def _run_task_action(self, action: str, label: str, confirm_text: str, on_success) -> None:
        task_id = self._current_task_id()
        if task_id is None:
            messagebox.showwarning("未选择任务", "请先在左侧列表选择任务。")
            return
        if not messagebox.askyesno(f"二次确认：{label}", confirm_text, icon="warning"):
            return
        self._submit(
            "task-action",
            self._task_action_work(action, task_id),
            on_success,
            lambda exc: self._action_failed(label, exc),
            busy_widgets=list(self.task_action_widgets.values()) + [self.tasks_refresh_btn],
            busy_message=f"{label}中…（长任务最长约 180 秒，请勿关闭窗口）",
            on_finish=self._reapply_task_action_states,
        )

    def _reapply_task_action_states(self) -> None:
        if self.task_detail:
            self._update_task_action_states(self.task_detail)
        else:
            self._set_task_actions_enabled(False)

    def _task_action_success_refresh(self) -> None:
        self.refresh_tasks()
        self.refresh_approvals()
        self.refresh_overview()

    def _action_compose(self) -> None:
        task_id = self._current_task_id()
        if task_id is None:
            messagebox.showwarning("未选择任务", "请先在左侧列表选择任务。")
            return
        self._run_task_action(
            "compose",
            "重写并审核",
            f"将重写任务 {task_id} 的草稿并重新审核；通过后会自动申请审批。\n\n"
            "原草稿会保留为历史版本。该操作可能调用模型（30~120 秒）。继续？",
            self._on_compose_success,
        )

    def _on_compose_success(self, data: object) -> None:
        payload = data if isinstance(data, dict) else {}
        review = payload.get("review") or {}
        detail = payload.get("detail") or {}
        approval = payload.get("approval") or {}
        if isinstance(detail, dict) and detail:
            self.task_detail = detail
            self._render_task_detail(detail)
            self._update_task_action_states(detail)
        lines = [f"重写并审核完成。", f"审核：{'通过' if review.get('passed') else '未通过'}"]
        for note in review.get("notes") or []:
            lines.append(f"  · {note}")
        if isinstance(approval, dict) and approval:
            lines.append(f"审批 ID：{(approval.get('approval') or {}).get('approvalId')}")
        self.set_status("重写并审核完成")
        messagebox.showinfo("操作成功", "\n".join(lines))
        self._task_action_success_refresh()

    def _action_review(self) -> None:
        task_id = self._current_task_id()
        if task_id is None:
            messagebox.showwarning("未选择任务", "请先在左侧列表选择任务。")
            return
        self._run_task_action(
            "review",
            "只审核",
            f"将只重新审核任务 {task_id} 的当前草稿（不重写），通过后自动申请审批。继续？",
            self._on_review_success,
        )

    def _on_review_success(self, data: object) -> None:
        payload = data if isinstance(data, dict) else {}
        review = payload.get("review") or {}
        detail = payload.get("detail") or {}
        approval = payload.get("approval") or {}
        if isinstance(detail, dict) and detail:
            self.task_detail = detail
            self._render_task_detail(detail)
            self._update_task_action_states(detail)
        lines = [f"审核完成。", f"结果：{'通过' if review.get('passed') else '未通过'}"]
        for note in review.get("notes") or []:
            lines.append(f"  · {note}")
        if isinstance(approval, dict) and approval:
            lines.append(f"审批 ID：{(approval.get('approval') or {}).get('approvalId')}")
        self.set_status("审核完成")
        messagebox.showinfo("审核结果", "\n".join(lines))
        self._task_action_success_refresh()

    def _action_request_approval(self) -> None:
        task_id = self._current_task_id()
        if task_id is None:
            messagebox.showwarning("未选择任务", "请先在左侧列表选择任务。")
            return
        self._run_task_action(
            "request_approval",
            "申请审批",
            f"将为任务 {task_id} 创建一次性审批（仅当任务处于待审批状态）。\n\n"
            "审批绑定当前正文、图片清单、可见范围与账号；之后任一项变化都会使审批失效。继续？",
            self._on_request_approval_success,
        )

    def _on_request_approval_success(self, data: object) -> None:
        payload = data if isinstance(data, dict) else {}
        approval = payload.get("approval") or {}
        request = payload.get("request") or {}
        approval_id = (approval.get("approvalId") if isinstance(approval, dict) else None) or (
            request.get("approvalId") if isinstance(request, dict) else None
        )
        self.set_status(f"已申请审批：{approval_id}")
        messagebox.showinfo(
            "审批已创建",
            f"审批 ID：{approval_id or '—'}\n"
            f"过期时间：{local_time((approval or {}).get('expiresAt'))}\n"
            f"通过微信通道发送：{'是' if payload.get('delivered') else '否（请在本机客户端批准）'}",
        )
        self._task_action_success_refresh()

    def _action_prepare(self) -> None:
        task_id = self._current_task_id()
        if task_id is None:
            messagebox.showwarning("未选择任务", "请先在左侧列表选择任务。")
            return
        self._run_task_action(
            "prepare",
            "准备朋友圈（不发表）",
            f"将调用桌面执行器打开微信朋友圈编辑界面，填入任务 {task_id} 的正文与图片。\n\n"
            "此操作不会点击发表；需要任务已批准（APPROVED）且桌面执行器可用。继续？",
            self._on_prepare_success,
        )

    def _on_prepare_success(self, data: object) -> None:
        payload = data if isinstance(data, dict) else {}
        prepared = payload.get("prepared")
        warnings = payload.get("warnings") or []
        lines = [
            f"准备结果：{'成功（未发表）' if prepared else '未完成'}",
            f"文字匹配：{payload.get('textMatched')}",
            f"图片数量：{payload.get('imageCount')}",
            f"截图：{payload.get('screenshotPath') or '—'}",
        ]
        for warning in warnings:
            lines.append(f"  · {warning}")
        lines.append("")
        lines.append("提醒：准备阶段不会点击发表；真实发表需另行操作并二次确认。")
        self.set_status("准备朋友圈完成（未发表）")
        messagebox.showinfo("准备完成", "\n".join(lines))
        self._task_action_success_refresh()

    def _action_cancel(self) -> None:
        task_id = self._current_task_id()
        if task_id is None:
            messagebox.showwarning("未选择任务", "请先在左侧列表选择任务。")
            return
        self._run_task_action(
            "cancel",
            "取消任务",
            f"确认取消任务 {task_id}？\n\n取消会作废该任务的待审批；UNCERTAIN 状态不可取消。继续？",
            self._on_cancel_success,
        )

    def _on_cancel_success(self, data: object) -> None:
        payload = data if isinstance(data, dict) else {}
        task = payload.get("task") if isinstance(payload.get("task"), dict) else payload
        state = task.get("state") if isinstance(task, dict) else None
        task_id = task.get("taskId") if isinstance(task, dict) else None
        self.set_status(f"任务已取消：{task_id or ''} {state_text(state)}")
        messagebox.showinfo("已取消", f"任务状态：{state_text(state)}")
        self._task_action_success_refresh()
