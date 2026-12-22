from __future__ import annotations

from typing import TYPE_CHECKING

if TYPE_CHECKING:
    from client.tests.fake_admin_server import FakeAdminServer

import json
import time
from http.server import BaseHTTPRequestHandler, ThreadingHTTPServer
from typing import Any
from urllib.parse import parse_qs, unquote, urlsplit

from client.tests.sample_settings import (
    DRAFT_WORKFLOW_RESULT,
    make_png,
    sample_config,
    sample_persona,
)
from client.tests.sample_tasks import (
    PNG_MIME,
    _approval,
    sample_health,
    sample_history,
    sample_status,
    sample_task,
    sample_task_detail,
    sample_task_summary,
)


class _FakeHTTPServer(ThreadingHTTPServer):
    """把 FakeAdminServer 状态挂到 httpd 上供 handler 访问。"""

    daemon_threads = True
    fake_state: "FakeAdminServer"


class _FakeHandler(BaseHTTPRequestHandler):
    protocol_version = "HTTP/1.1"
    server_version = "FakeAdminAPI/1.0"

    # 避免把测试请求打印到 stderr
    def log_message(self, *_args: Any) -> None:  # noqa: D102
        return

    @property
    def fake(self) -> "FakeAdminServer":
        server = self.server
        assert isinstance(server, _FakeHTTPServer)
        return server.fake_state

    # -- 工具 ----------------------------------------------------------
    def _record(self, method: str, body_raw: bytes) -> Any:
        body_json: Any = None
        if body_raw:
            try:
                body_json = json.loads(body_raw.decode("utf-8"))
            except (UnicodeDecodeError, json.JSONDecodeError):
                body_json = None
        self.fake.record(
            {
                "method": method,
                "path": urlsplit(self.path).path,
                "raw_path": self.path,
                "headers": {key.lower(): value for key, value in self.headers.items()},
                "body_raw": body_raw,
                "body": body_json,
            }
        )
        return body_json

    def _read_body(self) -> bytes:
        try:
            length = int(self.headers.get("Content-Length") or 0)
        except ValueError:
            length = 0
        return self.rfile.read(length) if length > 0 else b""

    def _send_json(self, status: int, payload: Any) -> None:
        data = json.dumps(payload, ensure_ascii=False).encode("utf-8")
        self.send_response(status)
        self.send_header("Content-Type", "application/json; charset=utf-8")
        self.send_header("Content-Length", str(len(data)))
        self.send_header("Cache-Control", "no-store")
        self.end_headers()
        self.wfile.write(data)

    def _send_bytes(self, status: int, data: bytes, mime: str) -> None:
        self.send_response(status)
        self.send_header("Content-Type", mime)
        self.send_header("Content-Length", str(len(data)))
        self.end_headers()
        self.wfile.write(data)

    def _maybe_delay(self) -> None:
        delay = self.fake.delay_seconds
        if delay > 0:
            time.sleep(delay)

    # -- 分发 ----------------------------------------------------------
    def do_GET(self) -> None:  # noqa: N802
        try:
            self._dispatch("GET")
        except (BrokenPipeError, ConnectionResetError, ConnectionAbortedError):
            pass

    def do_POST(self) -> None:  # noqa: N802
        try:
            self._dispatch("POST")
        except (BrokenPipeError, ConnectionResetError, ConnectionAbortedError):
            pass

    def do_PATCH(self) -> None:  # noqa: N802
        try:
            self._dispatch("PATCH")
        except (BrokenPipeError, ConnectionResetError, ConnectionAbortedError):
            pass

    def do_DELETE(self) -> None:  # noqa: N802
        try:
            self._dispatch("DELETE")
        except (BrokenPipeError, ConnectionResetError, ConnectionAbortedError):
            pass

    def _dispatch(self, method: str) -> None:
        body_raw = self._read_body() if method in ("POST", "PATCH") else b""
        body = self._record(method, body_raw)
        self._maybe_delay()

        fail_status, business, raw_next = self.fake.pop_failure()
        if raw_next is not None:
            status, payload_bytes, mime = raw_next
            self.send_response(status)
            self.send_header("Content-Type", mime)
            self.send_header("Content-Length", str(len(payload_bytes)))
            self.end_headers()
            self.wfile.write(payload_bytes)
            return
        if fail_status is not None:
            self._send_json(fail_status, {"ok": False, "message": "模拟内部错误", "errorCode": "INTERNAL_ERROR"})
            return
        if business is not None:
            self._send_json(200, {"ok": False, **business})
            return

        path = urlsplit(self.path).path
        if not path.startswith("/api/"):
            self._send_json(404, {"ok": False, "message": "未知端点"})
            return

        supplied = self.headers.get("X-Moments-Token") or ""
        authorization = self.headers.get("Authorization") or ""
        if authorization.startswith("Bearer "):
            supplied = authorization[7:].strip()
        if supplied != self.fake.token:
            self._send_json(401, {"ok": False, "message": "缺少或错误的本机管理令牌"})
            return

        query = parse_qs(urlsplit(self.path).query)

        if method == "GET" and path == "/api/health":
            self._send_json(200, {"ok": True, "data": sample_health()})
            return
        if method == "GET" and path == "/api/status":
            self._send_json(200, {"ok": True, "data": sample_status()})
            return
        if method == "GET" and path == "/api/tasks":
            self._send_json(200, {"ok": True, "data": [sample_task_summary()]})
            return
        if method == "GET" and path == "/api/tasks/task_demo_0001":
            self._send_json(200, {"ok": True, "data": sample_task_detail()})
            return
        if method == "GET" and path.startswith("/api/tasks/"):
            if "task_demo" not in path:
                self._send_json(404, {"ok": False, "message": "未知端点或方法"})
                return
            self._send_json(200, {"ok": True, "data": sample_task_detail()})
            return
        if method == "GET" and path == "/api/persona":
            self._send_json(200, {"ok": True, "data": sample_persona()})
            return
        if method == "GET" and path == "/api/config":
            self._send_json(200, {"ok": True, "data": sample_config()})
            return
        if method == "GET" and path == "/api/approvals":
            self._send_json(200, {"ok": True, "data": [_approval()]})
            return
        if method == "GET" and path == "/api/history":
            self._send_json(200, {"ok": True, "data": sample_history()})
            return
        if method == "GET" and path.startswith("/api/assets/") and path.endswith("/raw"):
            asset_id = path.split("/")[3]
            seed = 1 if "0002" in asset_id else 0
            self._send_bytes(200, make_png(240, 240, seed=seed), PNG_MIME)
            return
        if method == "GET" and path.startswith("/api/preview/"):
            self._send_json(200, {"ok": True, "data": sample_task_detail()["preview"]})
            return

        if method == "POST" and path == "/api/workflow/draft":
            result = json.loads(json.dumps(DRAFT_WORKFLOW_RESULT))
            if isinstance(body, dict) and body.get("topic") == "触发沉默":
                self._send_json(200, {"ok": True, "data": {"silent": True, "reason": "示例：模型判断没有值得表达的内容", "taskId": None}})
                return
            self._send_json(200, {"ok": True, "data": result})
            return
        if method == "POST" and path.endswith("/compose"):
            self._send_json(
                200,
                {
                    "ok": True,
                    "data": {
                        "composed": sample_task_summary()["draft"],
                        "review": {"passed": True, "notes": ["示例：重写后审核通过"], "flags": []},
                        "approval": DRAFT_WORKFLOW_RESULT["approval"],
                        "detail": sample_task_detail(),
                    },
                },
            )
            return
        if method == "POST" and path.endswith("/review"):
            self._send_json(
                200,
                {
                    "ok": True,
                    "data": {
                        "review": {"passed": True, "notes": ["示例：只审核通过"], "flags": []},
                        "approval": DRAFT_WORKFLOW_RESULT["approval"],
                        "detail": sample_task_detail(),
                    },
                },
            )
            return
        if method == "POST" and path.endswith("/request-approval"):
            self._send_json(200, {"ok": True, "data": DRAFT_WORKFLOW_RESULT["approval"]})
            return
        if method == "POST" and path.endswith("/prepare"):
            self._send_json(
                200,
                {
                    "ok": True,
                    "data": {
                        "attempt": sample_task_summary()["attempts"][0],
                        "task": sample_task(),
                        "prepared": True,
                        "screenshotPath": "data/desktop/screenshots/demo-prepare.png",
                        "textMatched": True,
                        "imageCount": 2,
                        "warnings": ["示例数据：未点击发表"],
                        "idempotent": False,
                    },
                },
            )
            return
        if method == "POST" and path.endswith("/publish"):
            self._send_json(
                200,
                {
                    "ok": False,
                    "message": "当前发布模式为 PREPARE_ONLY，真实发表被拒绝",
                    "errorCode": "PUBLISH_MODE_DISABLED",
                },
            )
            return
        if method == "POST" and path.endswith("/cancel"):
            self._send_json(200, {"ok": True, "data": {**sample_task(), "state": "CANCELLED"}})
            return
        if method == "POST" and "/approvals/" in path and (path.endswith("/approve") or path.endswith("/reject")):
            status = "approved" if path.endswith("/approve") else "rejected"
            self._send_json(200, {"ok": True, "data": _approval(status=status)})
            return
        if method == "POST" and path in ("/api/pause", "/api/resume", "/api/kill", "/api/unkill"):
            paused = path == "/api/pause"
            kill = path == "/api/kill"
            self._send_json(200, {"ok": True, "data": {"paused": paused, "killSwitch": kill}})
            return
        if method == "POST" and path.startswith("/api/uncertain/") and path.endswith("/resolve"):
            self._send_json(
                200,
                {
                    "ok": True,
                    "data": {
                        "attempt": {**sample_task_summary()["attempts"][0], "state": "VERIFIED" if body and body.get("resolution") == "PUBLISHED" else "FAILED"},
                        "verification": {"verified": True, "method": "manual", "notes": ["示例：人工核对"]},
                    },
                },
            )
            return
        if method == "POST" and path.startswith("/api/attempts/") and path.endswith("/verify"):
            attempt_id = path.split("/")[3]
            if "missing" in attempt_id:
                self._send_json(500, {"ok": False, "message": "发布尝试不存在"})
                return
            self._send_json(
                200,
                {
                    "ok": True,
                    "data": {
                        "attempt": {**sample_task_summary()["attempts"][0], "state": "VERIFIED"},
                        "verification": {
                            "verified": True,
                            "method": "desktop_dom",
                            "publishedAt": "2026-10-20T10:10:00.000Z",
                            "visibleText": sample_task_summary()["draft"]["text"][:40],
                            "imageCount": 2,
                            "evidencePath": "data/desktop/screenshots/demo-verify.png",
                            "notes": ["示例：桌面执行器核验通过"],
                        },
                        "task": {**sample_task(), "state": "PUBLISHED"},
                    },
                },
            )
            return

        # -- 社交记忆（chat-memory）------------------------------------
        if method == "GET" and path == "/api/chat-memory":
            self._send_json(200, {"ok": True, "data": self.fake.chat_memory_view()})
            return
        if method == "POST" and path == "/api/chat-memory/settings":
            if not isinstance(body, dict) or not body:
                self._send_json(400, {"ok": False, "message": "设置必须是 JSON 对象"})
                return
            merged = dict(self.fake.chat_memory_settings or {})
            merged.update(body)
            self.fake.chat_memory_settings = merged
            self.fake.chat_memory_enabled = bool(merged.get("enabled", self.fake.chat_memory_enabled))
            view = self.fake.chat_memory_view()
            self._send_json(200, {"ok": True, "data": view["settings"]})
            return
        if method == "POST" and path == "/api/chat-memory/sync":
            if not self.fake.chat_memory_enabled:
                self._send_json(
                    200,
                    {"ok": False, "message": "社交记忆未开启（chatMemory.enabled=false）", "errorCode": "CHAT_MEMORY_DISABLED"},
                )
                return
            self._send_json(
                200,
                {
                    "ok": True,
                    "data": {
                        "conversations": 2,
                        "newMessages": 6,
                        "impressionsUpdated": 2,
                        "skipped": [{"label": "私聊A", "reason": "includePrivate=false，已跳过私聊"}],
                        "errors": [],
                    },
                },
            )
            return
        if method == "PATCH" and path.startswith("/api/chat-memory/members/"):
            if not self.fake.chat_memory_view()["enabled"]:
                self._send_json(
                    200,
                    {"ok": False, "message": "社交记忆未启用（chatMemory.enabled=false）", "errorCode": "CHAT_MEMORY_DISABLED"},
                )
                return
            impression_id = unquote(path.rsplit("/", 1)[-1])
            view = self.fake.chat_memory_view()
            member = next(
                (item for conversation in view["conversations"] for item in conversation["members"]
                 if item["impressionId"] == impression_id),
                None,
            )
            if member is None:
                self._send_json(404, {"ok": False, "message": "人物印象不存在", "errorCode": "CHAT_MEMBER_NOT_FOUND"})
                return
            override = dict(self.fake.chat_member_overrides.get(impression_id, {}))
            if isinstance(body, dict):
                for key in ("alias", "summary", "traits", "topics", "style"):
                    if key in body:
                        override[key] = body[key]
                override["status"] = body.get("status") if isinstance(body.get("status"), str) else "owner_edited"
                override["source"] = "owner"
            self.fake.chat_member_overrides[impression_id] = override
            member.update(override)
            self._send_json(200, {"ok": True, "data": member})
            return
        if method == "DELETE" and path.startswith("/api/chat-memory/members/"):
            impression_id = unquote(path.rsplit("/", 1)[-1])
            self.fake.chat_deleted_members.add(impression_id)
            self._send_json(200, {"ok": True, "data": {"impressionId": impression_id, "deleted": True}})
            return
        if method == "DELETE" and path.startswith("/api/chat-memory/conversations/"):
            conversation_key = unquote(path.rsplit("/", 1)[-1])
            view = self.fake.chat_memory_view()
            target = next(
                (item for item in view["conversations"]
                 if item["conversation"]["conversationKey"] == conversation_key),
                None,
            )
            members = len(target["members"]) if target else 0
            self.fake.chat_deleted_conversations.add(conversation_key)
            self._send_json(
                200,
                {"ok": True, "data": {"conversationKey": conversation_key, "messages": 12, "members": members}},
            )
            return

        self._send_json(404, {"ok": False, "message": "未知端点或方法"})
