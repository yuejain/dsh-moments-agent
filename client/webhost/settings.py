"""Persisted client settings, setup progress and publish mode changes."""

from __future__ import annotations

import json
import os
import sys
import urllib.error
import urllib.parse
import urllib.request
from pathlib import Path


FROZEN = bool(getattr(sys, "frozen", False))
RESOURCE_ROOT = Path(getattr(sys, "_MEIPASS", Path(__file__).resolve().parents[2]))
PROJECT_ROOT = Path(sys.executable).resolve().parent if FROZEN else RESOURCE_ROOT
CLIENT_ROOT = PROJECT_ROOT / "client"
WEB_ROOT = RESOURCE_ROOT / "client" / "web"
CONFIG_PATH = CLIENT_ROOT / "moments-client.json"
SETUP_STATE_PATH = CLIENT_ROOT / "setup-state.json"
DEFAULT_ADMIN_URL = "http://127.0.0.1:18766"
DEFAULT_TOKEN_FILE = PROJECT_ROOT / "data" / "admin-token.txt"
DEFAULT_DATA_DIR = PROJECT_ROOT / "data"

PUBLISH_MODES = ("PREPARE_ONLY", "APPROVAL_REQUIRED", "POLICY_AUTONOMOUS")

def apply_executor_mode(executor, mode):
    if mode not in PUBLISH_MODES:
        raise ValueError("无效发表模式")
    executor.app.config.mode = mode
    executor.app.config.allow_publish = mode != "PREPARE_ONLY"
    executor.app.config.geometry_allow_publish = mode != "PREPARE_ONLY"


def plugin_mode_request(state, payload=None):
    token = state.token()
    if not token:
        raise ValueError("管理令牌不存在，请先连接 DSH 插件")
    request = urllib.request.Request(state.admin_url + "/api/publish-mode",
        data=None if payload is None else json.dumps(payload).encode("utf-8"),
        headers={"X-Moments-Token": token, "Content-Type": "application/json"})
    with urllib.request.urlopen(request, timeout=5) as response:
        result = json.load(response)
    if not result.get("ok") or result.get("data", {}).get("mode") not in PUBLISH_MODES:
        raise ValueError("插件发表模式接口返回无效结果，请重载新版 DSH 插件")
    return result["data"]


def change_publish_mode(state, payload):
    mode = payload.get("mode")
    if mode not in PUBLISH_MODES:
        raise ValueError("无效发表模式")
    executor = state.executor
    if executor is None:
        raise ValueError("当前是界面预览模式，请使用完整 EXE 切换发表权限")
    if not executor.app._exec_lock.acquire(blocking=False):
        raise ValueError("执行器正在操作微信，暂不能切换模式")
    try:
        # During a cross-service update, deny publishing first. On any uncertain
        # network result retain PREPARE_ONLY, never restore a permissive mode.
        apply_executor_mode(executor, "PREPARE_ONLY")
        result = plugin_mode_request(state, payload)
        apply_executor_mode(executor, result["mode"])
        return {**result, "executorMode": executor.app.config.mode, "synchronized": True}
    finally:
        executor.app._exec_lock.release()


def _is_loopback_url(value: str) -> bool:
    try:
        parsed = urllib.parse.urlsplit(value)
    except ValueError:
        return False
    return parsed.scheme == "http" and parsed.hostname in ("127.0.0.1", "localhost", "::1")


def load_input_mode(*, panel=False):
    fallback = "quiet" if panel else "foreground"
    path = CONFIG_PATH.with_name("desktop-input.json")
    try:
        data = json.loads(path.read_text(encoding="utf-8-sig"))
        return data.get("mode") if data.get("mode") in ("foreground", "background", "quiet") else fallback
    except (OSError, ValueError, AttributeError):
        return fallback


def load_settings() -> dict:
    settings = {
        "baseUrl": DEFAULT_ADMIN_URL,
        "tokenFile": str(DEFAULT_TOKEN_FILE),
        "dataDir": str(DEFAULT_DATA_DIR),
    }
    if CONFIG_PATH.is_file():
        try:
            data = json.loads(CONFIG_PATH.read_text(encoding="utf-8-sig"))
        except (OSError, json.JSONDecodeError):
            data = {}
        for key in ("baseUrl", "tokenFile", "dataDir"):
            if isinstance(data.get(key), str) and data[key].strip():
                settings[key] = data[key].strip()
    path = Path(settings["tokenFile"]).expanduser()
    if not path.is_absolute():
        path = PROJECT_ROOT / path
    settings["tokenFile"] = str(path)
    data_dir = Path(settings["dataDir"]).expanduser()
    if not data_dir.is_absolute():
        data_dir = PROJECT_ROOT / data_dir
    settings["dataDir"] = str(data_dir)
    return settings


def save_settings(base_url: str, token_file: str, data_dir: str) -> None:
    payload = {
        "version": 1,
        "baseUrl": base_url,
        "tokenFile": token_file,
        "dataDir": data_dir,
        "_comment": "本文件不保存管理令牌；令牌只从 tokenFile 指向的文件读取。",
    }
    CONFIG_PATH.parent.mkdir(parents=True, exist_ok=True)
    temporary = CONFIG_PATH.with_name(CONFIG_PATH.name + ".tmp")
    temporary.write_text(json.dumps(payload, ensure_ascii=False, indent=2) + "\n", encoding="utf-8")
    os.replace(temporary, CONFIG_PATH)


def startup_settings() -> dict:
    """The portable template is not a user-selected connection. Discover it too."""
    settings = load_settings()
    is_default = (settings["baseUrl"] == DEFAULT_ADMIN_URL
                  and Path(settings["dataDir"]).resolve() == DEFAULT_DATA_DIR.resolve()
                  and Path(settings["tokenFile"]).resolve() == DEFAULT_TOKEN_FILE.resolve())
    if not CONFIG_PATH.is_file() or (is_default and not DEFAULT_TOKEN_FILE.is_file()):
        from client.discovery import discover
        detected = discover(PROJECT_ROOT).get("suggestedClientConfig")
        if detected:
            settings.update({key: detected[key] for key in ("baseUrl", "tokenFile", "dataDir")})
    return settings


def load_setup_state() -> dict:
    """首次配置教程的持久化进度；只存布尔步骤与完成时间，不含任何凭据。"""
    default = {"version": 1, "completed": False, "completedAt": None, "steps": {}}
    if not SETUP_STATE_PATH.is_file():
        return default
    try:
        data = json.loads(SETUP_STATE_PATH.read_text(encoding="utf-8"))
    except (OSError, json.JSONDecodeError):
        return default
    if not isinstance(data, dict):
        return default
    steps = data.get("steps")
    clean_steps = {}
    if isinstance(steps, dict):
        for key, value in list(steps.items())[:32]:
            if isinstance(key, str) and 0 < len(key) <= 64 and isinstance(value, bool):
                clean_steps[key] = value
    completed_at = data.get("completedAt")
    if not isinstance(completed_at, str):
        completed_at = None
    return {
        "version": 1,
        "completed": bool(data.get("completed", False)),
        "completedAt": completed_at,
        "steps": clean_steps,
    }


def save_setup_state(state: dict) -> None:
    SETUP_STATE_PATH.parent.mkdir(parents=True, exist_ok=True)
    temporary = SETUP_STATE_PATH.with_name(SETUP_STATE_PATH.name + ".tmp")
    temporary.write_text(json.dumps(state, ensure_ascii=False, indent=2) + "\n", encoding="utf-8")
    os.replace(temporary, SETUP_STATE_PATH)


# -- 首次启动 ---------------------------------------------------------------


def first_run_status() -> dict:
    """判断是否首次启动；只读取本地配置与教程进度，不触发任何探测。"""
    config_missing = not CONFIG_PATH.is_file()
    setup_completed = bool(load_setup_state().get("completed"))
    return {
        "firstRun": not setup_completed,
        "setupCompleted": setup_completed,
        "configMissing": bool(config_missing),
    }

def redact_home_path(value: str | None, home: str | None) -> str:
    """把用户 home 前缀替换为 ``~``（与 auto_configure.public_summary 的脱敏保持一致）。"""
    text = str(value or "")
    if not text or not home:
        return text
    variants = {home, home.replace("\\", "/"), home.replace("/", "\\")}
    for variant in sorted((item for item in variants if item), key=len, reverse=True):
        if text.lower().startswith(variant.lower()):
            return "~" + text[len(variant):]
    return text


def detected_data_dir(plan, summary: dict) -> str | None:
    """从检测结果取插件 dataDir 的真实绝对路径（``~`` 展开；相对路径拒绝）。

    优先用未脱敏的 ``plan.detected.dataDir``；退回 public_summary 中的值并展开 ``~``，
    保证写进客户端配置的是真实路径而不是 ``~``。
    """
    detected = getattr(plan, "detected", None)
    value = detected.get("dataDir") if isinstance(detected, dict) else None
    if not isinstance(value, str) or not value.strip():
        public_detected = summary.get("detected") if isinstance(summary, dict) else None
        value = public_detected.get("dataDir") if isinstance(public_detected, dict) else None
    if not isinstance(value, str) or not value.strip():
        return None
    try:
        path = Path(value.strip()).expanduser()
    except (OSError, RuntimeError, ValueError):
        return None
    if not path.is_absolute():
        return None
    return str(path)


def write_client_config_for_plan(state: "ClientState", plan, summary: dict) -> dict:
    """apply 成功后把客户端连接配置指向检测到的 dataDir/令牌；写盘失败由调用方降级为 warning。"""
    result = {"updated": False, "baseUrl": None, "tokenFile": None, "dataDir": None}
    data_dir = detected_data_dir(plan, summary)
    if not data_dir:
        return result
    base_url = (state.admin_url or DEFAULT_ADMIN_URL).rstrip("/")
    token_file = str(Path(data_dir) / "admin-token.txt")
    executor = getattr(state, "executor", None)
    restart_required = executor is not None and Path(executor.app.config.token_file).resolve().parent != Path(data_dir).resolve()
    lock = executor.app._exec_lock if restart_required else None
    if lock is not None and not lock.acquire(blocking=False):
        raise ValueError("执行器正在操作微信，请完成后再更新客户端数据目录")
    try:
        if restart_required:
            apply_executor_mode(executor, "PREPARE_ONLY")
        save_settings(base_url, token_file, data_dir)
        state.admin_url = base_url
        state.token_file = Path(token_file)
        state.data_dir = Path(data_dir)
    finally:
        if lock is not None:
            lock.release()
    result.update(updated=True, baseUrl=base_url, tokenFile=token_file, dataDir=data_dir, restartRequired=restart_required)
    return result
