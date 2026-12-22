from __future__ import annotations

import threading
from typing import Any, Mapping
from .config import (
    ExecutorError,
    MAX_TEXT_LENGTH,
    normalize_text,
    require_content_hash,
    require_id_field,
)


class DeleteEndpoint:
    @staticmethod
    def _delete_failure(
        code: str,
        message: str,
        *,
        deleted: bool = False,
        uncertain: bool = False,
        screenshot_path: str | None = None,
    ) -> dict[str, Any]:
        return {
            "ok": False,
            "deleted": deleted,
            "uncertain": uncertain,
            "screenshotPath": screenshot_path,
            "errorCode": code,
            "message": message,
        }

    def _validate_delete_payload(self, payload: Mapping[str, Any]) -> dict[str, Any]:
        if not isinstance(payload, Mapping):
            raise ExecutorError("BAD_REQUEST", "请求体必须是 JSON 对象")
        task_id = require_id_field(payload, "taskId")
        attempt_id = require_id_field(payload, "attemptId")
        content_hash = require_content_hash(payload)
        account_id = require_id_field(payload, "accountId")
        raw_expected = payload.get("expectedText")
        if not isinstance(raw_expected, str) or not raw_expected.strip():
            raise ExecutorError("BAD_REQUEST", "expectedText 必须是非空字符串")
        max_text = min(int(self.config.max_text_length), MAX_TEXT_LENGTH)
        if len(raw_expected) > max_text:
            raise ExecutorError("BAD_REQUEST", f"expectedText 过长（最多 {max_text} 字符）")
        return {
            "taskId": task_id,
            "attemptId": attempt_id,
            "contentHash": content_hash,
            "accountId": account_id,
            "expectedText": raw_expected,
        }

    def delete(self, payload: Mapping[str, Any]) -> dict[str, Any]:
        """删除已发布朋友圈（仅 geometry 驱动；attempt 绑定 + 内容哈希校验）。"""
        try:
            request = self._validate_delete_payload(payload)
        except ExecutorError as exc:
            return self._delete_failure(exc.code, exc.message)
        except Exception as exc:
            self.logger.exception("delete 请求校验未预期异常")
            return self._delete_failure("INTERNAL_ERROR", f"请求校验失败（{type(exc).__name__}）")

        if not bool(getattr(self._driver, "supports_delete", False)):
            return self._delete_failure(
                "DESKTOP_UNSUPPORTED",
                "当前驱动不支持删除已发布朋友圈（仅 geometry 驱动支持）",
            )
        if not getattr(self.config, "effective_geometry_publish", False):
            return self._delete_failure(
                "PUBLISH_MODE_DISABLED",
                "几何驱动未开启删除权限（需要 --geometry-allow-publish + --allow-publish + 第二或第三档）",
            )
        attempt_id = request["attemptId"]
        with self._state_lock:
            snapshot = self._prepared.get(attempt_id)
            submitted = attempt_id in self._submitted
            cancelled = attempt_id in self._cancelled
        if snapshot is None:
            return self._delete_failure(
                "BAD_REQUEST",
                "没有该 attempt 的准备记录，无法绑定删除目标",
            )
        if not submitted:
            return self._delete_failure(
                "BAD_REQUEST",
                "只能删除已经点击发表的 attempt（未点击发表的准备内容请取消而不是删除）",
            )
        if cancelled:
            return self._delete_failure("CANCELLED", "该 attempt 已取消，未执行删除")
        if request["contentHash"].lower() != snapshot.content_hash.lower():
            return self._delete_failure(
                "CONTENT_CHANGED",
                "contentHash 与准备记录不一致，拒绝删除，需重新审批",
            )
        if request["accountId"] != snapshot.account_id:
            return self._delete_failure(
                "ACCOUNT_MISMATCH",
                "accountId 与准备记录不一致，拒绝删除，需重新审批",
            )
        if request["taskId"] != snapshot.task_id:
            return self._delete_failure("BAD_REQUEST", "taskId 与准备记录不一致，拒绝删除")
        if normalize_text(request["expectedText"]) != normalize_text(snapshot.text):
            return self._delete_failure(
                "CONTENT_CHANGED",
                "expectedText 与审批快照正文不一致，拒绝删除（避免误删其他动态）",
            )

        if not self._exec_lock.acquire(blocking=False):
            return self._delete_failure("EXECUTOR_BUSY", "已有执行中的任务，请稍后重试")
        cancel_event = threading.Event()
        try:
            with self._state_lock:
                self._active_attempt = attempt_id
                self._active_kind = "delete"
                self._cancel_events[attempt_id] = cancel_event
            evidence = self._artifact_path(attempt_id, "-deleted.png")
            self.logger.info("收到 delete 请求 attemptId=%s", attempt_id)
            outcome = self._driver.delete_published(
                request["expectedText"],
                evidence_path=evidence,
                timeout=self.config.click_timeout,
            )
            payload = outcome.to_dict() if hasattr(outcome, "to_dict") else dict(outcome)
            with self._state_lock:
                self._deletions[attempt_id] = payload
            return payload
        except ExecutorError as exc:
            self.logger.warning("删除失败 attemptId=%s code=%s", attempt_id, exc.code)
            return self._delete_failure(exc.code, exc.message, uncertain=True)
        except Exception as exc:
            self.logger.exception("delete 未预期异常 attemptId=%s", attempt_id)
            return self._delete_failure(
                "UNCERTAIN",
                f"删除流程发生未预期异常（{type(exc).__name__}），无法确认是否已删除，禁止自动重试",
                uncertain=True,
            )
        finally:
            with self._state_lock:
                self._cancel_events.pop(attempt_id, None)
                self._active_attempt = None
                self._active_kind = None
            self._exec_lock.release()
