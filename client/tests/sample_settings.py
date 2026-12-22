from __future__ import annotations

import struct
import zlib
from typing import Any

from client.tests.sample_tasks import _approval, sample_task_detail


def sample_chat_memory(enabled: bool = True) -> dict[str, Any]:
    """社交记忆示例数据（全部为占位符：示例群 / 联系人A / 群友A）。

    enabled=False 时模拟默认关闭：没有会话与统计，只有默认设置。
    """
    settings: dict[str, Any] = {
        "enabled": enabled,
        "includePrivate": False,
        "conversations": [],
        "syncIntervalMinutes": 60,
        "maxMessagesPerConversation": 200,
        "retentionDays": 30,
        "impressionTtlDays": 90,
        "maxMembersPerConversation": 100,
        "anonymizeInPrompts": True,
        "useLlmExtraction": True,
    }
    if not enabled:
        return {
            "enabled": False,
            "settings": settings,
            "stats": {"conversations": 0, "messages": 0, "members": 0, "lastSyncedAt": None},
            "conversations": [],
        }

    conversations: list[dict[str, Any]] = [
        {
            "conversation": {
                "conversationKey": "conv_demo_group_0001",
                "kind": "group",
                "label": "群聊A",
                "displayName": "示例群",
                "enabled": True,
                "lastSyncedAt": "2026-10-25T08:00:00.000Z",
                "lastMessageAt": "2026-10-25T07:42:00.000Z",
                "createdAt": "2026-10-20T09:10:00.000Z",
                "updatedAt": "2026-10-25T08:00:00.000Z",
            },
            "members": [
                {
                    "impressionId": "imp_demo_group_0001",
                    "alias": "群友A",
                    "displayName": "联系人A",
                    "summary": "常聊周末活动和附近的小店，表达直接、爱开玩笑。",
                    "traits": ["爱玩梗", "表达直接"],
                    "topics": ["周末计划", "美食"],
                    "style": "短句、语气轻松",
                    "confidence": 0.72,
                    "evidenceCount": 5,
                    "status": "observed",
                    "source": "auto",
                    "firstSeenAt": "2026-10-21T10:00:00.000Z",
                    "lastSeenAt": "2026-10-25T07:42:00.000Z",
                    "updatedAt": "2026-10-25T08:00:00.000Z",
                    "expiresAt": "2027-01-23T08:00:00.000Z",
                },
                {
                    "impressionId": "imp_demo_group_0002",
                    "alias": "群友B",
                    "displayName": "联系人B",
                    "summary": "经常分享工具和长文，讨论时认真、乐于补充细节。",
                    "traits": ["乐于分享", "认真讨论"],
                    "topics": ["效率工具"],
                    "style": "偏长句，喜欢补充背景",
                    "confidence": 0.41,
                    "evidenceCount": 2,
                    "status": "new",
                    "source": "auto",
                    "firstSeenAt": "2026-10-24T12:00:00.000Z",
                    "lastSeenAt": "2026-10-25T07:40:00.000Z",
                    "updatedAt": "2026-10-25T08:00:00.000Z",
                    "expiresAt": "2027-01-23T08:00:00.000Z",
                },
            ],
        },
        {
            "conversation": {
                "conversationKey": "conv_demo_private_0001",
                "kind": "private",
                "label": "私聊A",
                "displayName": "联系人A",
                "enabled": False,
                "lastSyncedAt": None,
                "lastMessageAt": "2026-10-24T22:10:00.000Z",
                "createdAt": "2026-10-20T09:12:00.000Z",
                "updatedAt": "2026-10-24T22:10:00.000Z",
            },
            "members": [],
        },
    ]
    return {
        "enabled": True,
        "settings": settings,
        "stats": {"conversations": 2, "messages": 24, "members": 2, "lastSyncedAt": "2026-10-25T08:00:00.000Z"},
        "conversations": conversations,
    }


def sample_persona() -> dict[str, Any]:
    return {
        "soul": (
            "# 人格示例（只读）\n\n"
            "这是一个演示用的数字人格文本。真实内容来自 persona/SOUL.md。\n\n"
            "## 表达倾向\n"
            "- 克制、具体，优先写真实的观察与细节。\n"
            "- 不虚构现场、不冒充亲历、不使用夸张的排比。\n"
            "- 有不确定的地方就承认不确定。\n"
        ),
        "visualStyle": (
            "# 视觉风格示例（只读）\n\n"
            "- 低饱和、自然光、静物优先。\n"
            "- 避免出现可识别人脸与真实事件现场。\n"
            "- 1:1 与 4:3 为主。\n"
        ),
        "source": "persona/SOUL.md",
        "loadedAt": "2026-10-20T09:00:00.000Z",
    }


def sample_config() -> dict[str, Any]:
    return {
        "publishMode": "PREPARE_ONLY",
        "scheduleEnabled": False,
        "killSwitch": False,
        "ownerChannel": "manual",
        "llm": {"provider": "deepseek-account", "model": "deepseek-flash"},
        "wechatAgent": {
            "enabled": False,
            "readerBaseUrl": "http://127.0.0.1:11231",
            "hookBaseUrl": "http://127.0.0.1:11230",
            "ownerConfigured": False,
            "accountConfigured": False,
        },
        "desktopExecutor": {"enabled": False, "baseUrl": "http://127.0.0.1:18765"},
        "images": {"providers": ["manual-subscription", "local-import"], "officialApiEnabled": False},
        "policy": {
            "dailyLimit": 2,
            "minIntervalMinutes": 180,
            "quietHours": ["23:00", "08:00"],
            "requireApproval": True,
            "approvalTtlMinutes": 120,
            "minScoreToPublish": 0.62,
            "timeZone": "Asia/Shanghai",
        },
    }


DRAFT_WORKFLOW_RESULT: dict[str, Any] = {
    "silent": False,
    "taskId": "task_demo_0002",
    "review": {
        "passed": True,
        "notes": ["示例数据：隐私与来源检查通过"],
        "flags": [],
    },
    "approval": {
        "approval": _approval(approvalId="approval_demo_0002", taskId="task_demo_0002"),
        "request": {
            "approvalId": "approval_demo_0002",
            "taskId": "task_demo_0002",
            "contentHash": "9f2c1d4b7a6e8f0c3b5d7e9a1c2f4b6d8e0a2c4f6b8d0e2a4c6f8b0d2e4a6c8f",
            "visibility": "PUBLIC",
            "expiresAt": "2026-10-20T11:30:00.000Z",
            "ownerMessage": "请在所有者的管理客户端中批准这条朋友圈。",
        },
        "delivered": False,
    },
    "detail": sample_task_detail(),
}


# ----------------------------------------------------------------------
# 一张纯 Python 生成的渐变 PNG（无第三方库、无隐私内容）
# ----------------------------------------------------------------------
def make_png(width: int = 240, height: int = 240, seed: int = 0) -> bytes:
    raw = bytearray()
    for y in range(height):
        raw.append(0)  # filter type 0
        for x in range(width):
            r = 40 + (x * 120 // max(1, width - 1))
            g = 70 + (y * 110 // max(1, height - 1))
            b = 120 + ((x + y + seed * 40) * 70 // max(1, width + height - 2))
            raw.extend((min(r, 255), min(g, 255), min(b, 255)))

    def chunk(tag: bytes, payload: bytes) -> bytes:
        body = tag + payload
        return struct.pack(">I", len(payload)) + body + struct.pack(">I", zlib.crc32(body) & 0xFFFFFFFF)

    header = struct.pack(">IIBBBBB", width, height, 8, 2, 0, 0, 0)
    return b"\x89PNG\r\n\x1a\n" + chunk(b"IHDR", header) + chunk(b"IDAT", zlib.compress(bytes(raw), 9)) + chunk(b"IEND", b"")
