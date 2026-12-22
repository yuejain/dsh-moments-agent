"""Desktop executor, local discovery and connection settings endpoints."""

from __future__ import annotations

import json
import os
import time
import urllib.error
import urllib.parse
import urllib.request
from pathlib import Path

from client.executor import executor_input_mode
from client.version import VERSION
from client.webhost import settings
from client.webhost.settings import (
    DEFAULT_ADMIN_URL,
    DEFAULT_DATA_DIR,
    DEFAULT_TOKEN_FILE,
    PROJECT_ROOT,
    _is_loopback_url,
    apply_executor_mode,
    load_input_mode,
)


_discovery_cache = None
_discovery_cache_at = 0.0


class DesktopRoutes:
    def _client_info(self) -> None:
        self._send_json(
            200,
            {
                "ok": True,
                "data": {
                    "name": "DSH Moments Agent 客户端",
                    "panelOrigin": getattr(self.server, "panel_origin", None),
                    "panelId": getattr(self.server, "panel_id", None),
                    "version": VERSION,
                    "adminUrl": self.state.admin_url,
                    "tokenFile": str(self.state.token_file),
                    "tokenFileExists": self.state.token_file.is_file(),
                    "dataDir": str(self.state.data_dir),
                    "startedAt": self.state.started_at,
                    "now": time.time(),
                    "pid": os.getpid(),
                },
            },
        )

    def _executor_info(self) -> None:
        executor = self.state.executor
        if executor is None:
            self._send_json(200, {"ok": True, "data": {"embedded": False}})
            return
        health = executor.app.health()
        status = executor.app.status()
        # 不把原始微信账号或任何令牌返回浏览器。
        status.pop("accountId", None)
        status.pop("notes", None)
        saved_input = load_input_mode(panel=bool(getattr(self.server, "panel_id", None)))
        self._send_json(200, {"ok": True, "data": {
            "embedded": True, "pid": os.getpid(), "port": executor.server.server_port,
            "health": health, "status": status,
            "inputMode": executor_input_mode(executor.app.config),
            "savedInputMode": saved_input,
            "backgroundCapture": executor.app.config.geometry_background_capture,
            "inputRestartRequired": executor_input_mode(executor.app.config) != saved_input,
            "accountConfigured": bool(executor.app.config.expected_account_id),
            "declaredVersion": executor.app.config.assumed_client_version,
            "restartRequired": Path(executor.app.config.token_file).resolve().parent != self.state.data_dir.resolve(),
        }})

    def _save_input_mode(self):
        payload = json.loads(self._read_body().decode("utf-8") or "{}")
        if not isinstance(payload, dict) or payload.get("mode") not in ("foreground", "background", "quiet"):
            raise ValueError("输入方式必须为 foreground、background 或 quiet")
        executor = self.state.executor
        if executor is None:
            raise ValueError("需要本进程内置执行器")
        if not executor.app._exec_lock.acquire(blocking=False):
            raise ValueError("执行器正忙，请等待任务结束")
        try:
            if getattr(executor.app._driver, "_editor_open", False):
                raise ValueError("请先完成或取消当前已准备任务")
            path = settings.CONFIG_PATH.with_name("desktop-input.json")
            path.parent.mkdir(parents=True, exist_ok=True)
            temp = path.with_suffix(".tmp")
            temp.write_text(json.dumps({"mode": payload["mode"]}), encoding="utf-8")
            os.replace(temp, path)
        finally:
            executor.app._exec_lock.release()
        active = executor_input_mode(executor.app.config)
        self._send_json(200, {"ok": True, "data": {"savedInputMode": payload["mode"], "inputMode": active,
            "restartRequired": active != payload["mode"]}})

    def _client_config(self) -> None:
        # Report the effective connection, including startup discovery/CLI overrides.
        settings = {"baseUrl": self.state.admin_url, "tokenFile": str(self.state.token_file), "dataDir": str(self.state.data_dir)}
        self._send_json(200, {"ok": True, "data": {"baseUrl": settings["baseUrl"], "tokenFile": settings["tokenFile"], "dataDir": settings["dataDir"]}})

    def _discover_environment(self) -> None:
        from client.discovery import discover, local_url
        global _discovery_cache, _discovery_cache_at
        if _discovery_cache is None or time.monotonic() - _discovery_cache_at > 30 or "refresh=1" in self.path:
            _discovery_cache = discover(PROJECT_ROOT)
            _discovery_cache_at = time.monotonic()
        data = json.loads(json.dumps(_discovery_cache))
        token = self.state.token()
        if token:
            class NoRedirect(urllib.request.HTTPRedirectHandler):
                def redirect_request(self, *args, **kwargs):
                    return None
            try:
                request = urllib.request.Request(self.state.admin_url + "/api/environment", headers={"X-Moments-Token": token})
                with urllib.request.build_opener(NoRedirect).open(request, timeout=2) as response:
                    active = json.loads(response.read(1024 * 1024)).get("data", {})
                if isinstance(active, dict) and Path(str(active.get("packageRoot", ""))).is_dir() and Path(str(active.get("adminTokenFile", ""))).is_file():
                    data["activePlugin"] = {key: active.get(key) for key in ("packageRoot", "dataDir")}
                    data["suggestedClientConfig"] = {"baseUrl": self.state.admin_url, "tokenFile": active["adminTokenFile"],
                        "dataDir": active["dataDir"], "source": "authenticated-running-plugin", "verified": True}
                    wechat = active.get("wechatAgent", {})
                    if isinstance(wechat, dict):
                        data["activeWechatConnection"] = {"readerBaseUrl": local_url(wechat.get("readerBaseUrl")),
                            "hookBaseUrl": local_url(wechat.get("hookBaseUrl")), "readerConfigPath": wechat.get("readerConfigPath")}
            except (OSError, ValueError, TypeError, KeyError):
                pass
        self._send_json(200, {"ok": True, "data": data})

    def _locate_controls(self) -> None:
        executor = self.state.executor
        driver = getattr(executor.app, "_driver", None) if executor is not None else None
        if not hasattr(driver, "inspect_controls"):
            self._send_json(200, {"ok": True, "data": {"supported": False, "message": "需要内置 geometry 执行器；UIA 驱动按控件定位。"}})
            return
        if not executor.app._exec_lock.acquire(blocking=False):
            self._send_error_json(409, "执行器正忙，请等待当前操作完成后再诊断")
            return
        try:
            result = driver.inspect_controls()
            self._send_json(200, {"ok": True, "data": result})
        except Exception as exc:
            self._send_error_json(422, getattr(exc, "message", "无法识别当前微信窗口，请检查窗口与 OCR"))
        finally:
            executor.app._exec_lock.release()

    def _save_client_config(self) -> None:
        body = self._read_body()
        try:
            payload = json.loads(body.decode("utf-8") or "{}")
        except (UnicodeDecodeError, json.JSONDecodeError):
            raise ValueError("请求体不是合法 JSON")
        if not isinstance(payload, dict):
            raise ValueError("请求体必须是 JSON 对象")
        base_url = str(payload.get("baseUrl", "")).strip() or DEFAULT_ADMIN_URL
        token_file = str(payload.get("tokenFile", "")).strip() or str(DEFAULT_TOKEN_FILE)
        data_dir = str(payload.get("dataDir", "")).strip() or str(DEFAULT_DATA_DIR)
        if not _is_loopback_url(base_url):
            raise ValueError("管理 API 地址只允许 http 回环地址")
        base_url = base_url.rstrip("/")
        def resolve_setting_path(value):
            path = Path(value).expanduser()
            return (path if path.is_absolute() else PROJECT_ROOT / path).resolve()
        token_path = resolve_setting_path(token_file)
        data_path = resolve_setting_path(data_dir)
        executor = self.state.executor
        changed_connection = base_url != self.state.admin_url or token_path != self.state.token_file.resolve()
        restart_required = executor is not None and data_path != self.state.data_dir.resolve()
        lock = executor.app._exec_lock if executor is not None and changed_connection else None
        if lock is not None and not lock.acquire(blocking=False):
            raise ValueError("桌面执行器正忙，不能切换管理连接；请等待任务结束")
        try:
            if executor is not None and changed_connection:
                apply_executor_mode(executor, "PREPARE_ONLY")
            settings.save_settings(base_url, str(token_path), str(data_path))
            self.state.admin_url = base_url
            self.state.token_file = token_path
            if not restart_required:
                self.state.data_dir = data_path
        finally:
            if lock is not None:
                lock.release()
        self._send_json(200, {"ok": True, "data": {"baseUrl": base_url, "tokenFile": str(token_path),
            "dataDir": str(data_path), "restartRequired": restart_required,
            "modeSyncRequired": bool(executor is not None and changed_connection),
            "message": "连接配置已保存并生效" + ("；数据目录变更需重启客户端" if restart_required else "")}})
