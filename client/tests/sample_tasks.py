from __future__ import annotations

from typing import Any


PNG_MIME = "image/png"


# ----------------------------------------------------------------------
# 示例数据（故意包含中文与真实 API 字段，便于界面截图验收）
# ----------------------------------------------------------------------
def _approval(**overrides: Any) -> dict[str, Any]:
    record: dict[str, Any] = {
        "approvalId": "approval_demo_0001",
        "taskId": "task_demo_0001",
        "ownerId": "owner",
        "contentHash": "9f2c1d4b7a6e8f0c3b5d7e9a1c2f4b6d8e0a2c4f6b8d0e2a4c6f8b0d2e4a6c8f",
        "assetManifestHash": "1a2b3c4d5e6f708192a3b4c5d6e7f8091a2b3c4d5e6f708192a3b4c5d6e7f809",
        "visibility": "PUBLIC",
        "accountId": "wxid_demo_account",
        "nonce": "demo-nonce-0001",
        "status": "pending",
        "channel": "manual_admin",
        "createdAt": "2026-10-20T09:30:00.000Z",
        "expiresAt": "2026-10-20T11:30:00.000Z",
        "decidedAt": None,
        "consumedAt": None,
    }
    record.update(overrides)
    return record


def sample_health() -> dict[str, Any]:
    return {
        "ok": True,
        "plugin": "dsh-moments-agent",
        "version": "0.1.0",
        "dshVersion": "0.2.1-rc.2",
        "database": "ok",
        "killSwitch": False,
        "paused": False,
        "publishMode": "PREPARE_ONLY",
        "scheduleEnabled": False,
        "wechatAgent": {"status": "not_configured", "message": "未启用 WeChatAgent 适配器"},
        "desktopExecutor": {
            "status": "unavailable",
            "message": "桌面执行器不可用（示例数据）",
            "details": {
                "version": "4.1.15.13",
                "wechatInstalled": True,
                "wechatVersion": "4.1.15.13",
                "uiaAvailable": False,
                "allowPublish": False,
                "mode": "PREPARE_ONLY",
            },
        },
        "llm": {"status": "ok", "message": "DeepSeek 模型可用（示例数据）"},
        "images": {
            "status": "degraded",
            "message": "可用 Provider：manual-subscription, local-import",
            "details": {
                "capabilities": [
                    {"provider": "manual-subscription", "available": True},
                    {"provider": "local-import", "available": True},
                    {"provider": "local-generation", "available": False},
                ]
            },
        },
        "counts": {
            "DRAFT_READY": 1,
            "READY_FOR_APPROVAL": 1,
            "APPROVED": 1,
            "PUBLISHED": 2,
            "assets": 3,
        },
        "checkedAt": "2026-10-20T10:00:00.000Z",
    }


def sample_task() -> dict[str, Any]:
    return {
        "taskId": "task_demo_0001",
        "state": "READY_FOR_APPROVAL",
        "ideaId": "idea_demo_0001",
        "draftId": "draft_demo_0001",
        "visibility": "PUBLIC",
        "contentHash": "9f2c1d4b7a6e8f0c3b5d7e9a1c2f4b6d8e0a2c4f6b8d0e2a4c6f8b0d2e4a6c8f",
        "assetManifestHash": "1a2b3c4d5e6f708192a3b4c5d6e7f8091a2b3c4d5e6f708192a3b4c5d6e7f809",
        "accountId": "wxid_demo_account",
        "approvalId": "approval_demo_0001",
        "errorCode": None,
        "errorMessage": None,
        "createdAt": "2026-10-20T09:20:00.000Z",
        "updatedAt": "2026-10-20T09:30:00.000Z",
    }


def sample_assets() -> list[dict[str, Any]]:
    return [
        {
            "assetId": "asset_demo_0001",
            "sha256": "4d5e6f708192a3b4c5d6e7f8091a2b3c4d5e6f708192a3b4c5d6e7f8091a2b3c",
            "mime": PNG_MIME,
            "width": 512,
            "height": 512,
            "source": "local_import",
            "license": "owner-authorized",
        },
        {
            "assetId": "asset_demo_0002",
            "sha256": "5e6f708192a3b4c5d6e7f8091a2b3c4d5e6f708192a3b4c5d6e7f8091a2b3c4d",
            "mime": PNG_MIME,
            "width": 512,
            "height": 512,
            "source": "manual_subscription",
            "license": "owner-authorized",
        },
    ]


def sample_task_summary() -> dict[str, Any]:
    task = sample_task()
    return {
        "task": task,
        "idea": {
            "ideaId": "idea_demo_0001",
            "taskId": "task_demo_0001",
            "topic": "周二傍晚在河边走路的十分钟",
            "motivation": "记录一次无需刻意安排的散步，让注意力回到身体和环境。",
            "sourceType": "owner_topic",
            "sourceEvidence": "所有者指定主题：散步与城市噪音",
            "noveltyScore": 0.74,
            "personaScore": 0.81,
            "relevanceScore": 0.69,
            "riskFlags": [],
            "createdAt": "2026-10-20T09:20:00.000Z",
        },
        "draft": {
            "draftId": "draft_demo_0001",
            "taskId": "task_demo_0001",
            "ideaId": "idea_demo_0001",
            "version": 2,
            "text": (
                "河边那段路今天格外安静。\n\n"
                "走到桥下时，城市的噪音突然被水声盖住了一半。"
                "我没有戴耳机，也没有想事情，只是看着远处的灯一盏盏亮起来。\n\n"
                "有些放松不是计划出来的，是你刚好走到那里，刚好愿意停一会儿。"
            ),
            "tone": "克制、具体、不煽情",
            "createdAt": "2026-10-20T09:24:00.000Z",
            "updatedAt": "2026-10-20T09:28:00.000Z",
        },
        "assets": sample_assets(),
        "approval": _approval(),
        "approvals": [_approval()],
        "attempts": [
            {
                "attemptId": "attempt_demo_0001",
                "taskId": "task_demo_0001",
                "approvalId": "approval_demo_0001",
                "idempotencyKey": "idem_demo_0001",
                "contentHash": "9f2c1d4b7a6e8f0c3b5d7e9a1c2f4b6d8e0a2c4f6b8d0e2a4c6f8b0d2e4a6c8f",
                "assetManifestHash": "1a2b3c4d5e6f708192a3b4c5d6e7f8091a2b3c4d5e6f708192a3b4c5d6e7f809",
                "accountId": "wxid_demo_account",
                "state": "PLANNED",
                "mode": "PREPARE_ONLY",
                "createdAt": "2026-10-20T09:35:00.000Z",
                "updatedAt": "2026-10-20T09:35:00.000Z",
                "screenshotPath": None,
                "verification": None,
                "errorCode": None,
            }
        ],
        "attempt": None,
    }


def sample_task_detail() -> dict[str, Any]:
    summary = sample_task_summary()
    return {
        **summary,
        "preview": {
            "taskId": "task_demo_0001",
            "state": "READY_FOR_APPROVAL",
            "text": summary["draft"]["text"],
            "visibility": "PUBLIC",
            "accountId": "wxid_demo_account",
            "contentHash": summary["task"]["contentHash"],
            "assetManifestHash": summary["task"]["assetManifestHash"],
            "assets": [
                {
                    **asset,
                    "path": f"assets/demo/{asset['assetId']}.png",
                    "bytes": 4096,
                    "prompt": "",
                    "provider": "owner_upload",
                    "model": "",
                    "imageTaskId": None,
                    "perceptualHash": "0f0f0f0f0f0f0f0f",
                    "createdAt": "2026-10-20T09:25:00.000Z",
                }
                for asset in summary["assets"]
            ],
            "approvalRequired": True,
            "approvalId": "approval_demo_0001",
            "warnings": [],
        },
        "imageTasks": [
            {
                "imageTaskId": "image_task_demo_0001",
                "draftId": "draft_demo_0001",
                "taskId": "task_demo_0001",
                "prompt": "傍晚河边的散步视角，克制的城市光线",
                "negativePrompt": "不要出现人脸、文字",
                "aspectRatio": "1:1",
                "resolution": "1024x1024",
                "styleProfile": "静观、低饱和",
                "provider": "local_import",
                "status": "READY",
                "requiresUserAction": False,
                "attempts": 0,
                "lastError": None,
                "createdAt": "2026-10-20T09:22:00.000Z",
                "updatedAt": "2026-10-20T09:25:00.000Z",
                "expiresAt": "2026-10-21T09:22:00.000Z",
            }
        ],
        "draftVersions": [
            {
                "draftId": "draft_demo_0001",
                "version": 1,
                "text": "初稿示例：河边的灯亮起来，我停下来看了一会儿。",
                "contentHash": "aa11bb22cc33dd44ee55ff6600112233445566778899aabbccddeeff00112233",
                "createdAt": "2026-10-20T09:24:00.000Z",
            },
            {
                "draftId": "draft_demo_0001",
                "version": 2,
                "text": summary["draft"]["text"],
                "contentHash": "9f2c1d4b7a6e8f0c3b5d7e9a1c2f4b6d8e0a2c4f6b8d0e2a4c6f8b0d2e4a6c8f",
                "createdAt": "2026-10-20T09:28:00.000Z",
            },
        ],
        "audit": [
            {
                "eventId": "event_demo_0002",
                "at": "2026-10-20T09:30:00.000Z",
                "actor": "agent",
                "action": "request_approval",
                "taskId": "task_demo_0001",
                "previousState": "READY_FOR_APPROVAL",
                "nextState": "READY_FOR_APPROVAL",
                "reason": "等待所有者批准",
                "metadata": {"approvalId": "approval_demo_0001"},
            },
            {
                "eventId": "event_demo_0001",
                "at": "2026-10-20T09:20:00.000Z",
                "actor": "agent",
                "action": "task_created",
                "taskId": "task_demo_0001",
                "previousState": None,
                "nextState": "IDEA_CREATED",
                "reason": "示例任务",
                "metadata": {},
            },
        ],
    }


def sample_status() -> dict[str, Any]:
    return {
        "control": {
            "killSwitch": False,
            "paused": False,
            "pauseReason": "",
            "publishMode": "PREPARE_ONLY",
            "effectivePublishMode": "PREPARE_ONLY",
            "scheduleEnabled": False,
            "ownerChannel": "manual",
        },
        "accountId": "wxid_demo_account",
        "task": None,
        "attempts": [],
        "approvals": [],
        "imageTasks": [],
        "openTasks": [sample_task()],
        "pendingApprovals": [_approval()],
        "counts": {"DRAFT_READY": 1, "READY_FOR_APPROVAL": 1, "APPROVED": 1, "PUBLISHED": 2},
    }


def sample_history() -> dict[str, Any]:
    return {
        "published": [
            {
                "postId": "post_demo_0001",
                "taskId": "task_demo_0000",
                "attemptId": "attempt_demo_0000",
                "text": "雨停之后，楼下那家修表店的灯还亮着。老板说这块表再戴十年也没问题。",
                "visibility": "PUBLIC",
                "accountId": "wxid_demo_account",
                "contentHash": "bb22cc33dd44ee55ff6600112233445566778899aabbccddeeff00112233aa11",
                "publishedAt": "2026-10-19T12:10:00.000Z",
                "verified": True,
            }
        ],
        "ideas": [
            {
                "ideaId": "idea_demo_0001",
                "taskId": "task_demo_0001",
                "topic": "周二傍晚在河边走路的十分钟",
                "motivation": "记录一次无需刻意安排的散步。",
                "sourceType": "owner_topic",
                "sourceEvidence": "所有者指定主题",
                "noveltyScore": 0.74,
                "personaScore": 0.81,
                "relevanceScore": 0.69,
                "riskFlags": [],
                "createdAt": "2026-10-20T09:20:00.000Z",
            },
            {
                "ideaId": "idea_demo_0000",
                "taskId": "task_demo_0000",
                "topic": "旧物修理店与时间的刻度",
                "motivation": "从一次修表经历写耐心与工具。",
                "sourceType": "saved_opinion",
                "sourceEvidence": "个人笔记",
                "noveltyScore": 0.68,
                "personaScore": 0.77,
                "relevanceScore": 0.72,
                "riskFlags": ["UNVERIFIED_FACT"],
                "createdAt": "2026-10-19T11:40:00.000Z",
            },
        ],
    }
