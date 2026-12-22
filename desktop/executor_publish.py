from __future__ import annotations

import threading
from typing import Any, Mapping
from .config import (
    ExecutorError,
    MAX_ID_LENGTH,
    Verification,
    require_content_hash,
    require_id_field,
)


class PublishEndpoint:
    # -- publish ----------------------------------------------------------
    def _validate_publish_payload(self, payload: Mapping[str, Any]) -> dict[str, Any]:
        if not isinstance(payload, Mapping):
            raise ExecutorError("BAD_REQUEST", "请求体必须是 JSON 对象")
        task_id = require_id_field(payload, "taskId")
        attempt_id = require_id_field(payload, "attemptId")
        content_hash = require_content_hash(payload)
        account_id = require_id_field(payload, "accountId")
        approval_raw = payload.get("approvalId")
        if approval_raw is not None and not isinstance(approval_raw, str):
            raise ExecutorError("BAD_REQUEST", "approvalId 必须是字符串")
        approval_id = (approval_raw or "").strip()
        if len(approval_id) > MAX_ID_LENGTH:
            raise ExecutorError("BAD_REQUEST", "approvalId 过长")
        return {
            "taskId": task_id,
            "attemptId": attempt_id,
            "contentHash": content_hash,
            "accountId": account_id,
            "approvalId": approval_id,
        }

    def publish(self, payload: Mapping[str, Any]) -> dict[str, Any]:
        try:
            request = self._validate_publish_payload(payload)
        except ExecutorError as exc:
            return self._publish_failure(exc.code, exc.message)
        except Exception as exc:
            self.logger.exception("publish 请求校验未预期异常")
            return self._publish_failure("INTERNAL_ERROR", f"请求校验失败（{type(exc).__name__}）")

        if payload.get("publishMode") is not None and payload["publishMode"] != self.config.mode:
            return self._publish_failure("PUBLISH_MODE_DISABLED", "插件与执行器发表模式不一致，未点击发表")
        # 1) 发布权限：默认 PREPARE_ONLY 或未显式 --allow-publish 时，这里是死路。
        if not self.config.effective_allow_publish:
            return self._publish_failure(
                "PUBLISH_MODE_DISABLED",
                "未开启发表权限（需要 --allow-publish 且 mode 为 APPROVAL_REQUIRED 或 POLICY_AUTONOMOUS），未点击发表",
            )
        # 1b) 几何驱动额外要求 --geometry-allow-publish，绝不因驱动类型放大权限。
        if (
            getattr(self._driver, "driver_kind", "uia") == "geometry"
            and not getattr(self.config, "effective_geometry_publish", False)
        ):
            return self._publish_failure(
                "PUBLISH_MODE_DISABLED",
                "几何驱动未开启发表权限（需要 --geometry-allow-publish + --allow-publish + 第二或第三档），未点击发表",
            )
        # 2) 审批 ID
        if self.config.mode == "APPROVAL_REQUIRED" and not request["approvalId"]:
            return self._publish_failure("APPROVAL_REQUIRED", "缺少审批 ID，未点击发表")
        attempt_id = request["attemptId"]
        with self._state_lock:
            snapshot = self._prepared.get(attempt_id)
            already_submitted = attempt_id in self._submitted
            verification = self._verifications.get(attempt_id)
            cancelled = attempt_id in self._cancelled
        if already_submitted:
            return {
                "ok": False,
                "submitted": True,
                "verified": bool(verification.verified) if verification is not None else False,
                "uncertain": bool(verification is None or not verification.verified),
                "screenshotPath": verification.evidence_path if verification is not None else None,
                "verification": verification.to_dict() if verification is not None else None,
                "errorCode": "ALREADY_SUBMITTED",
                "message": "该 attempt 已经点击过发表，禁止重复点击",
            }
        if cancelled:
            return self._publish_failure("CANCELLED", "该 attempt 已取消，未点击发表")
        if snapshot is None:
            return self._publish_failure(
                "BAD_REQUEST",
                "没有该 attempt 的准备记录，必须先在同一执行器进程内完成 prepare",
            )
        # 3) contentHash / accountId 必须与 prepare 记录一致
        if request["contentHash"].lower() != snapshot.content_hash.lower():
            return self._publish_failure("CONTENT_CHANGED", "contentHash 与准备记录不一致，未点击发表，需重新审批")
        if request["accountId"] != snapshot.account_id:
            return self._publish_failure("ACCOUNT_MISMATCH", "accountId 与准备记录不一致，未点击发表，需重新审批")
        if request["taskId"] != snapshot.task_id:
            return self._publish_failure("BAD_REQUEST", "taskId 与准备记录不一致，未点击发表")

        if not self._exec_lock.acquire(blocking=False):
            return self._publish_failure("EXECUTOR_BUSY", "已有执行中的任务，请稍后重试")
        cancel_event = threading.Event()
        try:
            with self._state_lock:
                self._active_attempt = attempt_id
                self._active_kind = "publish"
                self._cancel_events[attempt_id] = cancel_event
            self.logger.info("收到 publish 请求 attemptId=%s approvalId=%s", attempt_id, request["approvalId"])
            outcome = self._editor.publish(
                snapshot,
                request,
                allow_publish=True,
                cancel_event=cancel_event,
            )
            with self._state_lock:
                if outcome.submitted:
                    self._submitted.add(attempt_id)
                if outcome.verification is not None:
                    self._verifications[attempt_id] = outcome.verification
            return outcome.to_dict()
        except Exception as exc:
            # 已进入 publish 且无法确定点击是否发生：保守返回 uncertain。
            self.logger.exception("publish 未预期异常 attemptId=%s", attempt_id)
            with self._state_lock:
                self._submitted.add(attempt_id)
            return {
                "ok": False,
                "submitted": True,
                "verified": False,
                "uncertain": True,
                "screenshotPath": snapshot.screenshot_path,
                "verification": None,
                "errorCode": "UNCERTAIN",
                "message": f"发布流程发生未预期异常（{type(exc).__name__}），无法确认结果，禁止自动重试",
            }
        finally:
            with self._state_lock:
                self._cancel_events.pop(attempt_id, None)
                self._active_attempt = None
                self._active_kind = None
            self._exec_lock.release()

    @staticmethod
    def _publish_failure(
        code: str,
        message: str,
        *,
        submitted: bool = False,
        uncertain: bool = False,
        verification: Verification | None = None,
        screenshot_path: str | None = None,
    ) -> dict[str, Any]:
        return {
            "ok": False,
            "submitted": submitted,
            "verified": bool(verification.verified) if verification is not None else False,
            "uncertain": uncertain,
            "screenshotPath": screenshot_path,
            "verification": verification.to_dict() if verification is not None else None,
            "errorCode": code,
            "message": message,
        }
