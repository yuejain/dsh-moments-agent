"""本机管理 API v1 客户端（requests 不可用，仅使用标准库）。

对应契约：``docs/architecture/admin-api.md``。

设计要点：
- UI 不直接拼 HTTP；所有网络访问都经过本模块。
- 管理令牌只在发起请求时从令牌文件读取，不保存在内存以外的任何地方，
  也绝不写入配置、日志、异常文本或界面。
- 只允许回环地址（127.0.0.1 / localhost / ::1），避免令牌被发送到远程服务。
- 错误统一映射为 :class:`ApiError`，``kind`` 区分
  config / connection / timeout / auth / http / business / protocol，
  ``user_message()`` 给出简体中文提示。
- 所有请求显式设置超时：普通 20s，创作/重写/审核 120s，准备 150s，发表 180s。

注意：``POST /api/attempts/{attemptId}/verify`` 已由插件实现（``runtime.verify``），
用于 UNCERTAIN 的自动核验；不会重试发表。UNCERTAIN 的人工核对仍走
``POST /api/uncertain/{attemptId}/resolve``。
"""

from __future__ import annotations

import urllib.error
import urllib.parse
import urllib.request

from client.api_transport import (
    ApiError,
    ApiTransport,
    DEFAULT_TIMEOUT,
    PREPARE_TIMEOUT,
    PUBLISH_TIMEOUT,
    TOKEN_HEADER,
    WORKFLOW_TIMEOUT,
    normalize_base_url,
    redact_secret,
)


class AdminApiClient(ApiTransport):
    """本机管理 API 客户端。

    用法::

        client = AdminApiClient("http://127.0.0.1:18766", Path("data/admin-token.txt"))
        health = client.health()
        client.approve(approval_id)
    """

    # ------------------------------------------------------------------
    # 只读端点
    # ------------------------------------------------------------------
    def health(self) -> dict[str, object]:
        data = self._api("GET", "/api/health")
        return data if isinstance(data, dict) else {}

    def status(self, task_id: str | None = None) -> dict[str, object]:
        data = self._api("GET", "/api/status", query={"taskId": task_id})
        return data if isinstance(data, dict) else {}

    def tasks(self, limit: int = 100) -> list[dict[str, object]]:
        data = self._api("GET", "/api/tasks", query={"limit": int(limit)})
        return data if isinstance(data, list) else []

    def task_detail(self, task_id: str) -> dict[str, object]:
        data = self._api("GET", f"/api/tasks/{urllib.parse.quote(str(task_id), safe='')}")
        return data if isinstance(data, dict) else {}

    def preview(self, task_id: str) -> dict[str, object]:
        data = self._api("GET", f"/api/preview/{urllib.parse.quote(str(task_id), safe='')}")
        return data if isinstance(data, dict) else {}

    def persona(self) -> dict[str, object]:
        data = self._api("GET", "/api/persona")
        return data if isinstance(data, dict) else {}

    def config_summary(self) -> dict[str, object]:
        data = self._api("GET", "/api/config")
        return data if isinstance(data, dict) else {}

    def approvals(self) -> list[dict[str, object]]:
        data = self._api("GET", "/api/approvals")
        return data if isinstance(data, list) else []

    def history(self, limit: int = 20) -> dict[str, object]:
        data = self._api("GET", "/api/history", query={"limit": int(limit)})
        return data if isinstance(data, dict) else {}

    def asset_raw(self, asset_id: str) -> tuple[bytes, str]:
        """读取素材原始字节；返回 (bytes, mime)。"""
        raw, _status, content_type = self._request(
            "GET",
            f"/api/assets/{urllib.parse.quote(str(asset_id), safe='')}/raw",
        )
        mime = content_type.split(";")[0].strip() if content_type else "application/octet-stream"
        return raw, mime

    # ------------------------------------------------------------------
    # 社交记忆（chat-memory）管理端点
    #
    # 契约见 docs/architecture/chat-memory.md 的「管理 API」一节：
    # - 默认关闭；只在所有者显式开启后读取 WeChatAgent 白名单内的会话；
    # - 真实昵称只在所有者本机视图出现，编辑/删除只影响本地印象数据；
    # - 客户端只调用本机回环管理 API，不接触聊天原文或微信数据库。
    # ------------------------------------------------------------------
    def chat_memory(self) -> dict[str, object]:
        """读取社交记忆总览：设置、统计、会话与人物印象（含本机真实昵称）。"""
        data = self._api("GET", "/api/chat-memory")
        return data if isinstance(data, dict) else {}

    def save_chat_memory_settings(self, payload: dict[str, object]) -> dict[str, object]:
        """保存社交记忆设置子集（enabled / includePrivate / 白名单等），返回完整设置。"""
        if not isinstance(payload, dict) or not payload:
            raise ApiError("社交记忆设置不能为空，且必须是 JSON 对象。", kind="config")
        data = self._api("POST", "/api/chat-memory/settings", body=dict(payload))
        return data if isinstance(data, dict) else {}

    def sync_chat_memory(self, *, force: bool = False) -> dict[str, object]:
        """立即同步一次：返回会话数、新消息数、印象更新数与跳过原因。

        同步可能触发本地模型提炼，使用较长的长任务超时；不会重试发表或写入聊天数据。
        """
        body: dict[str, object] = {"force": True} if force else {}
        data = self._api("POST", "/api/chat-memory/sync", body=body, timeout=self.workflow_timeout)
        return data if isinstance(data, dict) else {}

    def update_chat_member(self, impression_id: str, payload: dict[str, object]) -> dict[str, object]:
        """所有者修正单条人物印象（别名 / 摘要 / 标签 / 话题 / 风格）。"""
        if not isinstance(payload, dict) or not payload:
            raise ApiError("人物印象更新内容不能为空。", kind="config")
        path = f"/api/chat-memory/members/{urllib.parse.quote(str(impression_id), safe='')}"
        data = self._api("PATCH", path, body=dict(payload))
        return data if isinstance(data, dict) else {}

    def delete_chat_member(self, impression_id: str) -> dict[str, object]:
        """删除单条人物印象（只删本地数据，不修改微信聊天记录）。"""
        path = f"/api/chat-memory/members/{urllib.parse.quote(str(impression_id), safe='')}"
        data = self._api("DELETE", path)
        return data if isinstance(data, dict) else {}

    def purge_chat_conversation(self, conversation_key: str) -> dict[str, object]:
        """清除整个会话的本机消息与人物印象；返回被删除的 messages / members 数量。"""
        path = f"/api/chat-memory/conversations/{urllib.parse.quote(str(conversation_key), safe='')}"
        data = self._api("DELETE", path)
        return data if isinstance(data, dict) else {}

    # ------------------------------------------------------------------
    # 写入/长任务端点
    # ------------------------------------------------------------------
    def workflow_draft(
        self,
        *,
        topic: str | None = None,
        source_type: str | None = None,
        source_evidence: str | None = None,
        motivation: str | None = None,
    ) -> dict[str, object]:
        """一键创作：选题 -> 文案 -> 审核 -> 申请审批（绝不准备/发表）。"""
        body: dict[str, object] = {}
        if topic is not None and topic.strip():
            body["topic"] = topic.strip()
        if source_type is not None and source_type.strip():
            body["sourceType"] = source_type.strip()
        if source_evidence is not None and source_evidence.strip():
            body["sourceEvidence"] = source_evidence.strip()
        if motivation is not None and motivation.strip():
            body["motivation"] = motivation.strip()
        data = self._api("POST", "/api/workflow/draft", body=body, timeout=self.workflow_timeout)
        return data if isinstance(data, dict) else {}

    def compose(self, task_id: str, *, tone: str | None = None, feedback: str | None = None) -> dict[str, object]:
        """重写草稿并重新审核。"""
        body: dict[str, object] = {}
        if tone is not None and tone.strip():
            body["tone"] = tone.strip()
        if feedback is not None and feedback.strip():
            body["feedback"] = feedback.strip()
        path = f"/api/tasks/{urllib.parse.quote(str(task_id), safe='')}/compose"
        data = self._api("POST", path, body=body, timeout=self.workflow_timeout)
        return data if isinstance(data, dict) else {}

    def review(self, task_id: str) -> dict[str, object]:
        """只重新审核当前草稿（不重写）。"""
        path = f"/api/tasks/{urllib.parse.quote(str(task_id), safe='')}/review"
        data = self._api("POST", path, body={}, timeout=self.workflow_timeout)
        return data if isinstance(data, dict) else {}

    def request_approval(self, task_id: str) -> dict[str, object]:
        path = f"/api/tasks/{urllib.parse.quote(str(task_id), safe='')}/request-approval"
        data = self._api("POST", path, body={}, timeout=self.workflow_timeout)
        return data if isinstance(data, dict) else {}

    def prepare(self, task_id: str) -> dict[str, object]:
        """打开朋友圈编辑界面并填入图文（不点击发表）。"""
        path = f"/api/tasks/{urllib.parse.quote(str(task_id), safe='')}/prepare"
        data = self._api("POST", path, body={}, timeout=self.prepare_timeout)
        return data if isinstance(data, dict) else {}

    def publish(self, task_id: str, approval_id: str | None = None) -> dict[str, object]:
        """真实发表；默认配置下后端返回 PUBLISH_MODE_DISABLED。"""
        body: dict[str, object] = {}
        if approval_id is not None and str(approval_id).strip():
            body["approvalId"] = str(approval_id).strip()
        path = f"/api/tasks/{urllib.parse.quote(str(task_id), safe='')}/publish"
        data = self._api("POST", path, body=body, timeout=self.publish_timeout)
        return data if isinstance(data, dict) else {}

    def cancel(self, task_id: str) -> dict[str, object]:
        path = f"/api/tasks/{urllib.parse.quote(str(task_id), safe='')}/cancel"
        data = self._api("POST", path, body={}, timeout=self.timeout)
        return data if isinstance(data, dict) else {}

    def approve(self, approval_id: str, reason: str | None = None) -> dict[str, object]:
        body: dict[str, object] = {}
        if reason is not None and reason.strip():
            body["reason"] = reason.strip()
        path = f"/api/approvals/{urllib.parse.quote(str(approval_id), safe='')}/approve"
        data = self._api("POST", path, body=body, timeout=self.timeout)
        return data if isinstance(data, dict) else {}

    def reject(self, approval_id: str, reason: str | None = None) -> dict[str, object]:
        body: dict[str, object] = {}
        if reason is not None and reason.strip():
            body["reason"] = reason.strip()
        path = f"/api/approvals/{urllib.parse.quote(str(approval_id), safe='')}/reject"
        data = self._api("POST", path, body=body, timeout=self.timeout)
        return data if isinstance(data, dict) else {}

    def resolve_uncertain(self, attempt_id: str, resolution: str, note: str) -> dict[str, object]:
        """人工核对 UNCERTAIN：resolution 只能是 PUBLISHED 或 FAILED。"""
        if resolution not in ("PUBLISHED", "FAILED"):
            raise ApiError("resolution 必须是 PUBLISHED 或 FAILED。", kind="config")
        path = f"/api/uncertain/{urllib.parse.quote(str(attempt_id), safe='')}/resolve"
        data = self._api("POST", path, body={"resolution": resolution, "note": note}, timeout=self.timeout)
        return data if isinstance(data, dict) else {}

    # ------------------------------------------------------------------
    # 所有者控制
    # ------------------------------------------------------------------
    def pause(self, reason: str | None = None) -> dict[str, object]:
        return self._control("/api/pause", reason)

    def resume(self, reason: str | None = None) -> dict[str, object]:
        return self._control("/api/resume", reason)

    def kill(self, reason: str | None = None) -> dict[str, object]:
        return self._control("/api/kill", reason)

    def unkill(self, reason: str | None = None) -> dict[str, object]:
        return self._control("/api/unkill", reason)

    def _control(self, path: str, reason: str | None) -> dict[str, object]:
        body: dict[str, object] = {}
        if reason is not None and reason.strip():
            body["reason"] = reason.strip()
        data = self._api("POST", path, body=body, timeout=self.timeout)
        return data if isinstance(data, dict) else {}

    # ------------------------------------------------------------------
    # 发布尝试核验
    # ------------------------------------------------------------------
    def verify_attempt(self, attempt_id: str) -> dict[str, object]:
        """核验一次发布尝试（调用 ``POST /api/attempts/{attemptId}/verify``）。

        返回 ``{ attempt, verification, task }``。确认成功才会把任务收敛为
        ``PUBLISHED``；不会重试发表。
        """
        path = f"/api/attempts/{urllib.parse.quote(str(attempt_id), safe='')}/verify"
        data = self._api("POST", path, body={}, timeout=self.workflow_timeout)
        return data if isinstance(data, dict) else {}

    def attempt_status(self, task_id: str) -> dict[str, object]:
        """读取任务及其发布尝试的当前状态（只读，用于展示）。

        真正的核验请使用 :meth:`verify_attempt`。
        """
        return self.status(task_id)

    def test_connection(self) -> dict[str, object]:
        """设置页“测试连接”：返回 health 摘要。"""
        return self.health()
