"""假的本机管理 API（unittest 与界面截图演示用）。

只绑定 127.0.0.1 的随机端口，不访问网络、不接触真实数据库/凭据。
令牌由测试运行时随机生成，不写入仓库。

用法::

    server = FakeAdminServer()
    server.start()
    client = AdminApiClient(server.base_url, token_file)
    ...
    server.stop()

故障注入（用于验证客户端错误映射）：
- ``server.fail_next_status = 500``：下一个 /api 请求返回该 HTTP 状态；
- ``server.business_error = {"message": "...", "errorCode": "..."}``：
  下一个 /api 请求返回 HTTP 200 + ``ok=false``；
- ``server.delay_seconds = 0.5``：每个请求延迟响应（验证超时映射）。
"""

from __future__ import annotations

import secrets
import threading
from typing import Any

from client.tests.fake_admin_routes import _FakeHTTPServer, _FakeHandler
from client.tests.sample_settings import (
    DRAFT_WORKFLOW_RESULT,
    make_png,
    sample_chat_memory,
    sample_config,
    sample_persona,
)
from client.tests.sample_tasks import (
    PNG_MIME,
    sample_assets,
    sample_health,
    sample_history,
    sample_status,
    sample_task,
    sample_task_detail,
    sample_task_summary,
)


class FakeAdminServer:
    """可启停的假管理 API。"""

    def __init__(self, token: str | None = None) -> None:
        self.token = token or secrets.token_hex(32)
        self.requests: list[dict[str, Any]] = []
        self.lock = threading.Lock()
        self.fail_next_status: int | None = None
        self.business_error: dict[str, Any] | None = None
        self.raw_next: tuple[int, bytes, str] | None = None
        self.delay_seconds = 0.0
        # 社交记忆：默认模拟已在插件配置中开启（可被测试改为 False 验证默认关闭态）；
        # settings 覆盖与成员/会话删除只保存在本进程内，供界面交互演示使用。
        self.chat_memory_enabled = True
        self.chat_ever_enabled = False
        self.chat_memory_settings: dict[str, Any] | None = None
        self.chat_member_overrides: dict[str, dict[str, Any]] = {}
        self.chat_deleted_members: set[str] = set()
        self.chat_deleted_conversations: set[str] = set()
        self._httpd = _FakeHTTPServer(("127.0.0.1", 0), _FakeHandler)
        self._httpd.fake_state = self
        self._thread: threading.Thread | None = None

    # -- 生命周期 ------------------------------------------------------
    @property
    def port(self) -> int:
        return int(self._httpd.server_address[1])

    @property
    def base_url(self) -> str:
        return f"http://127.0.0.1:{self.port}"

    def start(self) -> "FakeAdminServer":
        self._thread = threading.Thread(target=self._httpd.serve_forever, name="fake-admin-api", daemon=True)
        self._thread.start()
        return self

    def stop(self) -> None:
        self._httpd.shutdown()
        self._httpd.server_close()
        if self._thread is not None:
            self._thread.join(timeout=5)
            self._thread = None

    def __enter__(self) -> "FakeAdminServer":
        return self.start()

    def __exit__(self, *_exc: Any) -> None:
        self.stop()

    # -- 断言辅助 ------------------------------------------------------
    @property
    def last_request(self) -> dict[str, Any] | None:
        with self.lock:
            return self.requests[-1] if self.requests else None

    def requests_for(self, path: str) -> list[dict[str, Any]]:
        with self.lock:
            return [item for item in self.requests if item["path"] == path]

    def record(self, item: dict[str, Any]) -> None:
        with self.lock:
            self.requests.append(item)

    def pop_failure(self) -> tuple[int | None, dict[str, Any] | None, tuple[int, bytes, str] | None]:
        with self.lock:
            status = self.fail_next_status
            self.fail_next_status = None
            business = self.business_error
            self.business_error = None
            raw = self.raw_next
            self.raw_next = None
        return status, business, raw

    # -- 社交记忆（可交互演示） ----------------------------------------
    def chat_memory_view(self) -> dict[str, Any]:
        """当前社交记忆视图：应用设置覆盖、人物修正与删除后的状态。

        与真实管理 API 一致：关闭总开关后仍返回本地已保存数据（从未同步过则为空），
        便于所有者查看与清除；修正人物印象需要先开启。
        """
        base_has_data = self.chat_memory_enabled or self.chat_ever_enabled
        data = sample_chat_memory(base_has_data)
        settings = data["settings"]
        if self.chat_memory_settings:
            settings.update(self.chat_memory_settings)
        enabled = bool(settings.get("enabled"))
        data["enabled"] = enabled
        if enabled:
            self.chat_ever_enabled = True
        if not (enabled or self.chat_ever_enabled):
            data["conversations"] = []
            data["stats"] = {"conversations": 0, "messages": 0, "members": 0, "lastSyncedAt": None}
            return data
        conversations: list[dict[str, Any]] = []
        for item in data["conversations"]:
            if item["conversation"]["conversationKey"] in self.chat_deleted_conversations:
                continue
            members = [
                {**member, **self.chat_member_overrides.get(member["impressionId"], {})}
                for member in item["members"]
                if member["impressionId"] not in self.chat_deleted_members
            ]
            conversations.append({**item, "members": members})
        data["conversations"] = conversations
        data["stats"] = {
            "conversations": len(conversations),
            "messages": max(0, 24 - 12 * len(self.chat_deleted_conversations)),
            "members": sum(len(item["members"]) for item in conversations),
            "lastSyncedAt": data["stats"]["lastSyncedAt"],
        }
        return data
