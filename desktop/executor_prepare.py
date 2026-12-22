from __future__ import annotations

import os
import threading
from typing import Any, Mapping
from .config import (
    ExecutorError,
    MAX_ASSETS,
    MAX_PATH_LENGTH,
    MAX_TEXT_LENGTH,
    PathGuardError,
    require_content_hash,
    require_id_field,
    require_visibility,
    resolve_under,
)


MAX_PREPARED_ATTEMPTS = 64


class PrepareEndpoint:
    # -- prepare ----------------------------------------------------------
    def _validate_prepare_payload(self, payload: Mapping[str, Any]) -> dict[str, Any]:
        if not isinstance(payload, Mapping):
            raise ExecutorError("BAD_REQUEST", "请求体必须是 JSON 对象")
        task_id = require_id_field(payload, "taskId")
        attempt_id = require_id_field(payload, "attemptId")
        raw_text = payload.get("text")
        if not isinstance(raw_text, str):
            raise ExecutorError("BAD_REQUEST", "字段 text 必须是字符串")
        max_text = min(int(self.config.max_text_length), MAX_TEXT_LENGTH)
        if len(raw_text) > max_text:
            raise ExecutorError("BAD_REQUEST", f"text 过长（最多 {max_text} 字符）")
        raw_assets = payload.get("assetPaths")
        if not isinstance(raw_assets, list):
            raise ExecutorError("BAD_REQUEST", "assetPaths 必须是字符串数组")
        max_images = min(int(self.config.max_images), MAX_ASSETS)
        if len(raw_assets) > max_images:
            raise ExecutorError("BAD_REQUEST", f"assetPaths 数量超过上限 {max_images}")
        resolved_assets: list[str] = []
        for index, item in enumerate(raw_assets):
            if not isinstance(item, str) or not item.strip():
                raise ExecutorError("BAD_REQUEST", f"assetPaths[{index}] 必须是非空字符串")
            if len(item) > MAX_PATH_LENGTH:
                raise ExecutorError("BAD_REQUEST", f"assetPaths[{index}] 过长")
            try:
                resolved = resolve_under(self._asset_roots, item, must_exist_file=True)
            except PathGuardError as exc:
                raise ExecutorError("BAD_REQUEST", f"assetPaths[{index}] 非法：{exc}") from exc
            resolved_assets.append(resolved)
        visibility = require_visibility(payload)
        content_hash = require_content_hash(payload)
        account_id = require_id_field(payload, "accountId")
        raw_screenshot_dir = payload.get("screenshotDir")
        if not isinstance(raw_screenshot_dir, str) or not raw_screenshot_dir.strip():
            raise ExecutorError("BAD_REQUEST", "screenshotDir 必须是非空字符串")
        try:
            screenshot_dir = resolve_under((self._screenshot_dir,), raw_screenshot_dir)
        except PathGuardError as exc:
            raise ExecutorError("BAD_REQUEST", f"screenshotDir 非法：{exc}") from exc
        if os.path.normcase(screenshot_dir) != os.path.normcase(self._screenshot_dir):
            raise ExecutorError("BAD_REQUEST", "screenshotDir 必须与执行器配置的截图目录一致")
        return {
            "taskId": task_id,
            "attemptId": attempt_id,
            "text": raw_text,
            "assetPaths": resolved_assets,
            "visibility": visibility,
            "contentHash": content_hash,
            "accountId": account_id,
            "screenshotDir": screenshot_dir,
        }

    def prepare(self, payload: Mapping[str, Any]) -> dict[str, Any]:
        try:
            request = self._validate_prepare_payload(payload)
        except ExecutorError as exc:
            return self._prepare_failure(exc.code, exc.message)
        except Exception as exc:
            self.logger.exception("prepare 请求校验未预期异常")
            return self._prepare_failure("INTERNAL_ERROR", f"请求校验失败（{type(exc).__name__}）")

        attempt_id = request["attemptId"]
        if not self._exec_lock.acquire(blocking=False):
            return self._prepare_failure("EXECUTOR_BUSY", "已有执行中的任务，请稍后重试")
        cancel_event = threading.Event()
        try:
            with self._state_lock:
                self._active_attempt = attempt_id
                self._active_kind = "prepare"
                self._cancel_events[attempt_id] = cancel_event
                self._cancelled.discard(attempt_id)
            self.logger.info("收到 prepare 请求 attemptId=%s", attempt_id)
            outcome = self._editor.prepare(request, cancel_event=cancel_event)
            if outcome.snapshot is not None:
                with self._state_lock:
                    self._prepared[attempt_id] = outcome.snapshot
                    while len(self._prepared) > MAX_PREPARED_ATTEMPTS:
                        self._prepared.popitem(last=False)
            return outcome.to_dict()
        except Exception as exc:  # editor 已捕获业务异常，这里是最后一道防线
            self.logger.exception("prepare 未预期异常 attemptId=%s", attempt_id)
            return self._prepare_failure("INTERNAL_ERROR", f"准备流程发生未预期异常（{type(exc).__name__}）")
        finally:
            with self._state_lock:
                self._cancel_events.pop(attempt_id, None)
                self._active_attempt = None
                self._active_kind = None
            self._exec_lock.release()

    @staticmethod
    def _prepare_failure(code: str, message: str, *, text_matched: bool = False, image_count: int = 0) -> dict[str, Any]:
        return {
            "ok": False,
            "prepared": False,
            "screenshotPath": None,
            "textMatched": text_matched,
            "imageCount": image_count,
            "warnings": [message] if message else [],
            "errorCode": code,
            "message": message,
        }
