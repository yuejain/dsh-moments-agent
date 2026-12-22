from __future__ import annotations

from dataclasses import dataclass, field
from functools import wraps
from typing import Any
from .config import ExecutorError, Verification


@dataclass
class PreparedSnapshot:
    """prepare 成功后保存在内存里的审批快照，publish 前必须与编辑器内容一致。"""

    task_id: str
    attempt_id: str
    text: str
    image_count: int
    visibility: str
    content_hash: str
    account_id: str
    screenshot_path: str | None
    prepared_at: str
    asset_paths: tuple[str, ...] = ()

    def to_dict(self) -> dict[str, Any]:
        return {
            "taskId": self.task_id,
            "attemptId": self.attempt_id,
            "text": self.text,
            "imageCount": self.image_count,
            "visibility": self.visibility,
            "contentHash": self.content_hash,
            "accountId": self.account_id,
            "screenshotPath": self.screenshot_path,
            "preparedAt": self.prepared_at,
        }


@dataclass
class PrepareOutcome:
    """POST /moments/prepare 的结果；字段名与协议一致（camelCase 在 to_dict）。"""

    ok: bool = False
    prepared: bool = False
    screenshot_path: str | None = None
    text_matched: bool = False
    image_count: int = 0
    warnings: list[str] = field(default_factory=list)
    error_code: str | None = None
    message: str = ""
    snapshot: PreparedSnapshot | None = None

    def to_dict(self) -> dict[str, Any]:
        return {
            "ok": self.ok,
            "prepared": self.prepared,
            "screenshotPath": self.screenshot_path,
            "textMatched": self.text_matched,
            "imageCount": self.image_count,
            "warnings": list(self.warnings),
            "errorCode": self.error_code,
            "message": self.message,
        }


@dataclass
class PublishOutcome:
    """POST /moments/publish 的结果。"""

    ok: bool = False
    submitted: bool = False
    verified: bool = False
    uncertain: bool = False
    screenshot_path: str | None = None
    verification: Verification | None = None
    error_code: str | None = None
    message: str = ""

    def to_dict(self) -> dict[str, Any]:
        return {
            "ok": self.ok,
            "submitted": self.submitted,
            "verified": self.verified,
            "uncertain": self.uncertain,
            "screenshotPath": self.screenshot_path,
            "verification": self.verification.to_dict() if self.verification is not None else None,
            "errorCode": self.error_code,
            "message": self.message,
        }


def quiet_operation(method):
    """One lease per prepare/publish, including readback and verification."""
    @wraps(method)
    def run(self, *args, **kwargs):
        if not self._config.geometry_quiet_mode:
            return method(self, *args, **kwargs)
        result = None
        try:
            with self._driver.execution_session(kwargs.get('cancel_event')):
                result = method(self, *args, **kwargs)
            return result
        except Exception as exc:
            message = str(exc) if isinstance(exc, ExecutorError) else '隐身会话发生异常，已停止操作'
            code = exc.code if isinstance(exc, ExecutorError) else 'INTERNAL_ERROR'
            if method.__name__ == 'prepare':
                return PrepareOutcome(error_code=code, message=message)
            submitted = bool(getattr(self._driver, '_submitted', False) or (result and result.submitted))
            return PublishOutcome(submitted=submitted, uncertain=submitted,
                error_code='UNCERTAIN' if submitted else code, message=message)
    return run
