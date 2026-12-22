from __future__ import annotations

from client.gui.widgets import (
    TERMINAL_STATES,
    approval_status_text,
    attempt_state_text,
    local_time,
    set_text,
    set_widgets_enabled,
    short_hash,
    shorten,
    state_text,
)


class TaskDetailView:
    def _render_task_detail(self, detail: dict[str, object]) -> None:
        task = detail.get("task") or {}
        idea = detail.get("idea") or {}
        draft = detail.get("draft") or {}
        assets = detail.get("assets") or []
        approvals = detail.get("approvals") or []
        attempts = detail.get("attempts") or []
        image_tasks = detail.get("imageTasks") or []
        preview = detail.get("preview") or {}
        audit = detail.get("audit") or []

        lines = [
            f"任务：{task.get('taskId', '—')}",
            f"状态：{state_text(task.get('state'))}",
            f"可见范围：{task.get('visibility', '—')}    账号：{task.get('accountId') or '—'}",
            f"内容哈希：{task.get('contentHash') or '—'}",
            f"素材清单哈希：{task.get('assetManifestHash') or '—'}",
            f"审批 ID：{task.get('approvalId') or '—'}",
            f"创建：{local_time(task.get('createdAt'))}    更新：{local_time(task.get('updatedAt'))}",
        ]
        if task.get("errorCode"):
            lines.append(f"错误：{task.get('errorCode')}  {task.get('errorMessage') or ''}")
        lines.append("")
        lines.append("【想法 idea】")
        if isinstance(idea, dict) and idea:
            lines += [
                f"主题：{idea.get('topic', '—')}",
                f"动机：{idea.get('motivation', '—')}",
                f"来源：{idea.get('sourceType', '—')}    依据：{shorten(idea.get('sourceEvidence'), 120)}",
                f"评分：novelty={idea.get('noveltyScore')} persona={idea.get('personaScore')} relevance={idea.get('relevanceScore')}",
                f"风险标记：{', '.join(str(item) for item in (idea.get('riskFlags') or [])) or '无'}",
            ]
        else:
            lines.append("（暂无想法记录）")
        lines.append("")
        lines.append("【草稿 draft】")
        if isinstance(draft, dict) and draft:
            lines += [
                f"版本：v{draft.get('version')}    语气：{draft.get('tone') or '—'}",
                "",
                str(draft.get("text") or "（空）"),
            ]
        else:
            lines.append("（暂无草稿）")
        lines.append("")
        lines.append(f"【图片素材 assets】共 {len(assets)} 个")
        for asset in assets if isinstance(assets, list) else []:
            if isinstance(asset, dict):
                lines.append(
                    f"  · {asset.get('assetId')}  {asset.get('mime')}  {asset.get('width')}x{asset.get('height')}  "
                    f"sha256={short_hash(asset.get('sha256'), 16)}  source={asset.get('source')}"
                )
        lines.append("")
        lines.append(f"【审批 approvals】共 {len(approvals)} 条")
        for approval in approvals if isinstance(approvals, list) else []:
            if isinstance(approval, dict):
                lines.append(
                    f"  · {approval.get('approvalId')}  {approval_status_text(approval.get('status'))}  "
                    f"渠道={approval.get('channel')}  过期={local_time(approval.get('expiresAt'))}  "
                    f"哈希={short_hash(approval.get('contentHash'), 16)}"
                )
        lines.append("")
        lines.append(f"【发布尝试 attempts】共 {len(attempts)} 条")
        for attempt in attempts if isinstance(attempts, list) else []:
            if isinstance(attempt, dict):
                verification = attempt.get("verification") or {}
                verified_text = ""
                if isinstance(verification, dict) and verification:
                    verified_text = f"  核验={verification.get('verified')}"
                lines.append(
                    f"  · {attempt.get('attemptId')}  {attempt_state_text(attempt.get('state'))}  "
                    f"模式={attempt.get('mode')}  创建={local_time(attempt.get('createdAt'))}"
                    f"{verified_text}"
                )
                if attempt.get("errorCode"):
                    lines.append(f"      错误码：{attempt.get('errorCode')}")
        lines.append("")
        lines.append(f"【图片任务 imageTasks】共 {len(image_tasks)} 条")
        for image_task in image_tasks if isinstance(image_tasks, list) else []:
            if isinstance(image_task, dict):
                lines.append(
                    f"  · {image_task.get('imageTaskId')}  provider={image_task.get('provider')}  "
                    f"status={image_task.get('status')}  需要用户操作={image_task.get('requiresUserAction')}"
                )
        if isinstance(preview, dict) and preview:
            lines.append("")
            lines.append("【预览 preview】")
            lines.append(f"contentHash：{preview.get('contentHash') or '—'}")
            lines.append(f"assetManifestHash：{preview.get('assetManifestHash') or '—'}")
            warnings = preview.get("warnings")
            if isinstance(warnings, list) and warnings:
                lines.append("警告：" + "；".join(str(item) for item in warnings))
        if isinstance(audit, list) and audit:
            lines.append("")
            lines.append("【最近审计】")
            for event in audit[:5]:
                if isinstance(event, dict):
                    lines.append(
                        f"  · {local_time(event.get('at'))}  {event.get('action')}  "
                        f"{event.get('previousState')} → {event.get('nextState')}  {shorten(event.get('reason'), 60)}"
                    )
        set_text(self.task_detail_text, "\n".join(lines))

    def _update_task_action_states(self, detail: dict[str, object]) -> None:
        task = detail.get("task") or {}
        state = str(task.get("state") or "")
        attempts = detail.get("attempts") or []
        latest_attempt = attempts[-1] if isinstance(attempts, list) and attempts else None
        latest_state = str((latest_attempt or {}).get("state") or "")
        publish_mode = ""
        control = (self.status or {}).get("control") or {}
        if isinstance(control, dict):
            publish_mode = str(control.get("publishMode") or "")
        if not publish_mode:
            publish_mode = str((self.health or {}).get("publishMode") or "")

        enabled = {
            "compose": state not in TERMINAL_STATES and state != "UNCERTAIN",
            "review": state not in TERMINAL_STATES and state != "UNCERTAIN",
            "request_approval": state == "READY_FOR_APPROVAL",
            "prepare": state == "APPROVED",
            "publish": bool(state),
            "cancel": state not in TERMINAL_STATES and state != "UNCERTAIN",
            "verify": bool(latest_attempt),
            "resolve": latest_state == "UNCERTAIN",
        }
        for key, button in self.task_action_widgets.items():
            set_widgets_enabled([button], enabled.get(key, False))

        hints = [f"当前状态：{state_text(state)}"]
        if state == "READY_FOR_APPROVAL":
            hints.append("可申请审批；批准后才可以准备朋友圈。")
        elif state == "APPROVED":
            hints.append("已批准：可准备朋友圈（只填图文，不点击发表）。")
        else:
            hints.append("“准备朋友圈”需要任务已批准（APPROVED）。")
        if publish_mode and publish_mode != "APPROVAL_REQUIRED":
            hints.append(
                f"当前发布模式为 {publish_mode}：点击“发表”会被后端明确拒绝（PUBLISH_MODE_DISABLED），不会真的发表。"
            )
        if latest_state == "UNCERTAIN":
            hints.append("最新尝试为 UNCERTAIN：禁止重复发表，请先“核验尝试”或“人工核对 UNCERTAIN”。")
        self.task_hint_var.set("  ".join(hints))
