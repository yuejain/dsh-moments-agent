from __future__ import annotations

import json
import os
from pathlib import Path
from typing import Any, Mapping
from .executor_protocol import ALLOWED_HOSTS, ConfigError
from .executor_settings import ExecutorConfig


_FLAT_KEY_ALIASES = {
    "geometryquietmode": "geometry_quiet_mode",
    "geometry_quiet_mode": "geometry_quiet_mode",
    "host": "host",
    "port": "port",
    "mode": "mode",
    "allowpublish": "allow_publish",
    "allow_publish": "allow_publish",
    "tokenfile": "token_file",
    "token_file": "token_file",
    "screenshotdir": "screenshot_dir",
    "screenshot_dir": "screenshot_dir",
    "assetroots": "asset_roots",
    "asset_roots": "asset_roots",
    "assetroot": "asset_roots",
    "asset_root": "asset_roots",
    "logfile": "log_file",
    "log_file": "log_file",
    "expectedaccountid": "expected_account_id",
    "expected_account_id": "expected_account_id",
    "trustedaccountsource": "trusted_account_source",
    "trusted_account_source": "trusted_account_source",
    "assumedclientversion": "assumed_client_version",
    "assumed_client_version": "assumed_client_version",
    "supportedversions": "supported_versions",
    "supported_versions": "supported_versions",
    "maxtextlength": "max_text_length",
    "max_text_length": "max_text_length",
    "maximages": "max_images",
    "max_images": "max_images",
    "statustimeout": "status_timeout",
    "status_timeout": "status_timeout",
    "preparetimeout": "prepare_timeout",
    "prepare_timeout": "prepare_timeout",
    "clicktimeout": "click_timeout",
    "click_timeout": "click_timeout",
    "verifytimeout": "verify_timeout",
    "verify_timeout": "verify_timeout",
    "screenshottimeout": "screenshot_timeout",
    "screenshot_timeout": "screenshot_timeout",
    "wechatexenames": "wechat_exe_names",
    "wechat_exe_names": "wechat_exe_names",
    "wechatwindowtitles": "wechat_window_titles",
    "wechat_window_titles": "wechat_window_titles",
    "wechatwindowclasses": "wechat_window_classes",
    "wechat_window_classes": "wechat_window_classes",
    # 微信 4.x 几何驱动（opt-in）
    "driver": "driver",
    "geometryallowpublish": "geometry_allow_publish",
    "geometry_allow_publish": "geometry_allow_publish",
    "geometrybackgroundinput": "geometry_background_input",
    "geometry_background_input": "geometry_background_input",
    "geometrybackgroundcapture": "geometry_background_capture",
    "geometry_background_capture": "geometry_background_capture",
    "geometrynormalizewindow": "geometry_normalize_window",
    "geometry_normalize_window": "geometry_normalize_window",
    "geometryrequireadmin": "geometry_require_admin",
    "geometry_require_admin": "geometry_require_admin",
    "ocrpython": "ocr_python",
    "ocr_python": "ocr_python",
    "maxpublishclickretries": "max_publish_click_retries",
    "max_publish_click_retries": "max_publish_click_retries",
    "retrybackoffseconds": "retry_backoff_seconds",
    "retry_backoff_seconds": "retry_backoff_seconds",
    "maxprepareattempts": "max_prepare_attempts",
    "max_prepare_attempts": "max_prepare_attempts",
    "geometrylongpressms": "geometry_long_press_ms",
    "geometry_long_press_ms": "geometry_long_press_ms",
    "geometrywaitafterclick": "geometry_wait_after_click",
    "geometry_wait_after_click": "geometry_wait_after_click",
    "geometrypastefallbackoffset": "geometry_paste_fallback_offset",
    "geometry_paste_fallback_offset": "geometry_paste_fallback_offset",
    "geometryocrtimeout": "geometry_ocr_timeout",
    "geometry_ocr_timeout": "geometry_ocr_timeout",
}


def _as_bool(value: Any, name: str) -> bool:
    if isinstance(value, bool):
        return value
    raise ConfigError(f"配置项 {name} 必须是布尔值")


def _as_str(value: Any, name: str) -> str:
    if not isinstance(value, str) or not value.strip():
        raise ConfigError(f"配置项 {name} 必须是非空字符串")
    return value.strip()


def _as_str_list(value: Any, name: str) -> tuple[str, ...]:
    if isinstance(value, str):
        return (value,)
    if not isinstance(value, (list, tuple)):
        raise ConfigError(f"配置项 {name} 必须是字符串数组")
    result: list[str] = []
    for item in value:
        if not isinstance(item, str) or not item.strip():
            raise ConfigError(f"配置项 {name} 的元素必须是非空字符串")
        result.append(item.strip())
    return tuple(result)


def _parse_base_url(url: str) -> int | None:
    """从 desktopExecutor.baseUrl 提取端口；只接受回环 http。"""
    from urllib.parse import urlparse

    parsed = urlparse(url)
    if parsed.scheme != "http":
        raise ConfigError("desktopExecutor.baseUrl 只允许 http 协议")
    if parsed.hostname not in ALLOWED_HOSTS:
        raise ConfigError("desktopExecutor.baseUrl 只允许回环地址")
    try:
        return parsed.port or 80
    except ValueError as exc:
        raise ConfigError("desktopExecutor.baseUrl 端口非法") from exc


def _resolve_config_path(value: str, base_dir: str) -> str:
    if os.path.isabs(value):
        return os.path.abspath(value)
    return os.path.abspath(os.path.join(base_dir, value))


def config_from_mapping(raw: Mapping[str, Any], *, base_dir: str | None = None) -> ExecutorConfig:
    """把 JSON 对象解析为 ExecutorConfig。

    兼容两种形态：
    1. 扁平执行器配置：``{"host": ..., "port": ..., "mode": ...}``；
    2. 插件 MomentsConfig：``{"publishMode": ..., "dataDir": ..., "desktopExecutor": {...},
       "wechatAgent": {"account": ...}, "images": {"assetDir": ...}, "policy": {...}}``。

    配置内的相对路径按**启动时工作目录**解析（与 CLI 参数一致），而不是配置文件所在目录，
    这样 ``--config config/desktop-executor.example.json`` 中的 ``data/...`` 会落到仓库根目录。
    """
    if not isinstance(raw, Mapping):
        raise ConfigError("配置文件根节点必须是 JSON 对象")
    base = os.path.abspath(base_dir or os.getcwd())
    nested = any(key in raw for key in ("desktopExecutor", "publishMode", "wechatAgent", "policy", "dataDir", "images"))
    if nested:
        return _config_from_nested_moments(raw, base)
    return _config_from_flat(raw, base)


def _config_from_flat(raw: Mapping[str, Any], base: str) -> ExecutorConfig:
    values: dict[str, Any] = {}
    for key, value in raw.items():
        alias = _FLAT_KEY_ALIASES.get(str(key).lower())
        if alias is None:
            continue
        if alias == "host":
            values[alias] = _as_str(value, key)
        elif alias == "port":
            if not isinstance(value, int) or isinstance(value, bool):
                raise ConfigError("配置项 port 必须是整数")
            values[alias] = value
        elif alias == "mode":
            values[alias] = _as_str(value, key).upper()
        elif alias == "allow_publish":
            values[alias] = _as_bool(value, key)
        elif alias in ("token_file", "log_file", "screenshot_dir", "expected_account_id", "trusted_account_source", "assumed_client_version", "ocr_python"):
            values[alias] = _as_str(value, key)
        elif alias == "driver":
            values[alias] = _as_str(value, key).lower()
        elif alias in ("geometry_allow_publish", "geometry_normalize_window", "geometry_require_admin", "geometry_background_capture", "geometry_background_input", "geometry_quiet_mode"):
            values[alias] = _as_bool(value, key)
        elif alias in ("max_publish_click_retries", "max_prepare_attempts", "geometry_long_press_ms"):
            if not isinstance(value, int) or isinstance(value, bool):
                raise ConfigError(f"配置项 {key} 必须是整数")
            values[alias] = value
        elif alias in ("retry_backoff_seconds", "geometry_wait_after_click"):
            if not isinstance(value, (int, float)) or isinstance(value, bool):
                raise ConfigError(f"配置项 {key} 必须是数字")
            values[alias] = float(value)
        elif alias == "geometry_paste_fallback_offset":
            if not isinstance(value, (list, tuple)) or len(value) != 2:
                raise ConfigError(f"配置项 {key} 必须是 [x, y] 两个整数")
            values[alias] = (int(value[0]), int(value[1]))
        elif alias in ("asset_roots", "supported_versions", "wechat_exe_names", "wechat_window_titles", "wechat_window_classes"):
            values[alias] = _as_str_list(value, key)
        elif alias in ("max_text_length", "max_images"):
            if not isinstance(value, int) or isinstance(value, bool):
                raise ConfigError(f"配置项 {key} 必须是整数")
            values[alias] = value
        elif alias.endswith("_timeout"):
            if not isinstance(value, (int, float)) or isinstance(value, bool):
                raise ConfigError(f"配置项 {key} 必须是数字")
            values[alias] = float(value)
    for key in ("token_file", "screenshot_dir", "log_file"):
        if key in values and values[key]:
            values[key] = _resolve_config_path(values[key], base)
    for key in ("asset_roots",):
        if key in values:
            values[key] = tuple(_resolve_config_path(item, base) for item in values[key])
    return ExecutorConfig(**values)


def _config_from_nested_moments(raw: Mapping[str, Any], base: str) -> ExecutorConfig:
    desktop = raw.get("desktopExecutor")
    if desktop is None:
        desktop = {}
    if not isinstance(desktop, Mapping):
        raise ConfigError("desktopExecutor 必须是 JSON 对象")
    wechat = raw.get("wechatAgent") if isinstance(raw.get("wechatAgent"), Mapping) else {}
    images = raw.get("images") if isinstance(raw.get("images"), Mapping) else {}
    policy = raw.get("policy") if isinstance(raw.get("policy"), Mapping) else {}
    data_dir = raw.get("dataDir") if isinstance(raw.get("dataDir"), str) and raw.get("dataDir").strip() else "data"

    values: dict[str, Any] = {}
    if desktop.get("host") is not None:
        values["host"] = _as_str(desktop["host"], "desktopExecutor.host")
    if desktop.get("port") is not None:
        if not isinstance(desktop["port"], int) or isinstance(desktop["port"], bool):
            raise ConfigError("desktopExecutor.port 必须是整数")
        values["port"] = desktop["port"]
    base_url = desktop.get("baseUrl")
    if isinstance(base_url, str) and "port" not in values:
        port = _parse_base_url(base_url)
        if port is not None:
            values["port"] = port
    if desktop.get("mode") is not None:
        values["mode"] = _as_str(desktop["mode"], "desktopExecutor.mode").upper()
    elif raw.get("publishMode") is not None:
        values["mode"] = _as_str(raw["publishMode"], "publishMode").upper()
    if desktop.get("allowPublish") is not None:
        values["allow_publish"] = _as_bool(desktop["allowPublish"], "desktopExecutor.allowPublish")
    elif raw.get("allowPublish") is not None:
        values["allow_publish"] = _as_bool(raw["allowPublish"], "allowPublish")
    if desktop.get("tokenFile") is not None:
        values["token_file"] = _resolve_config_path(_as_str(desktop["tokenFile"], "desktopExecutor.tokenFile"), base)
    if desktop.get("screenshotDir") is not None:
        values["screenshot_dir"] = _resolve_config_path(
            _as_str(desktop["screenshotDir"], "desktopExecutor.screenshotDir"), base
        )
    else:
        values["screenshot_dir"] = _resolve_config_path(os.path.join(data_dir, "desktop", "screenshots"), base)
    if desktop.get("logFile") is not None:
        values["log_file"] = _resolve_config_path(_as_str(desktop["logFile"], "desktopExecutor.logFile"), base)
    else:
        values["log_file"] = _resolve_config_path(os.path.join(data_dir, "desktop", "executor.log"), base)

    roots: list[str] = []
    if desktop.get("assetRoots") is not None:
        roots.extend(_as_str_list(desktop["assetRoots"], "desktopExecutor.assetRoots"))
    if isinstance(images.get("assetDir"), str) and images["assetDir"].strip():
        roots.append(images["assetDir"].strip())
    if not roots:
        roots = [os.path.join("assets")]
    values["asset_roots"] = tuple(_resolve_config_path(item, base) for item in roots)

    expected = desktop.get("expectedAccountId")
    if expected is None and isinstance(wechat.get("account"), str) and wechat["account"].strip():
        expected = wechat["account"].strip()
    if expected is not None:
        values["expected_account_id"] = _as_str(expected, "expectedAccountId")
    versions = desktop.get("supportedVersions")
    if versions is not None:
        values["supported_versions"] = _as_str_list(versions, "desktopExecutor.supportedVersions")
    if desktop.get("trustedAccountSource") is not None:
        values["trusted_account_source"] = _as_str(
            desktop["trustedAccountSource"], "desktopExecutor.trustedAccountSource"
        ).lower()
    if desktop.get("assumedClientVersion") is not None:
        values["assumed_client_version"] = _as_str(
            desktop["assumedClientVersion"], "desktopExecutor.assumedClientVersion"
        )
    if desktop.get("driver") is not None:
        values["driver"] = _as_str(desktop["driver"], "desktopExecutor.driver").lower()
    if desktop.get("geometryAllowPublish") is not None:
        values["geometry_allow_publish"] = _as_bool(
            desktop["geometryAllowPublish"], "desktopExecutor.geometryAllowPublish"
        )
    if desktop.get("ocrPython") is not None:
        values["ocr_python"] = _as_str(desktop["ocrPython"], "desktopExecutor.ocrPython")
    if desktop.get("geometryBackgroundInput") is not None:
        values["geometry_background_input"] = _as_bool(desktop["geometryBackgroundInput"], "desktopExecutor.geometryBackgroundInput")
    if desktop.get("geometryQuietMode") is not None:
        values["geometry_quiet_mode"] = _as_bool(desktop["geometryQuietMode"], "desktopExecutor.geometryQuietMode")
    if desktop.get("geometryBackgroundCapture") is not None:
        values["geometry_background_capture"] = _as_bool(desktop["geometryBackgroundCapture"], "desktopExecutor.geometryBackgroundCapture")
    if desktop.get("geometryNormalizeWindow") is not None:
        values['geometry_normalize_window'] = _as_bool(desktop['geometryNormalizeWindow'],'desktopExecutor.geometryNormalizeWindow')
    if desktop.get("geometryRequireAdmin") is not None:
        values["geometry_require_admin"] = _as_bool(
            desktop["geometryRequireAdmin"], "desktopExecutor.geometryRequireAdmin"
        )
    for source_key, target_key in (
        ("maxPublishClickRetries", "max_publish_click_retries"),
        ("maxPrepareAttempts", "max_prepare_attempts"),
        ("geometryLongPressMs", "geometry_long_press_ms"),
    ):
        if desktop.get(source_key) is not None:
            if not isinstance(desktop[source_key], int) or isinstance(desktop[source_key], bool):
                raise ConfigError(f"desktopExecutor.{source_key} 必须是整数")
            values[target_key] = desktop[source_key]
    for source_key, target_key in (
        ("retryBackoffSeconds", "retry_backoff_seconds"),
        ("geometryWaitAfterClick", "geometry_wait_after_click"),
        ("geometryOcrTimeout", "geometry_ocr_timeout"),
    ):
        if desktop.get(source_key) is not None:
            if not isinstance(desktop[source_key], (int, float)) or isinstance(desktop[source_key], bool):
                raise ConfigError(f"desktopExecutor.{source_key} 必须是数字")
            values[target_key] = float(desktop[source_key])
    if desktop.get("geometryPasteFallbackOffset") is not None:
        offset = desktop["geometryPasteFallbackOffset"]
        if not isinstance(offset, (list, tuple)) or len(offset) != 2:
            raise ConfigError("desktopExecutor.geometryPasteFallbackOffset 必须是 [x, y] 两个整数")
        values["geometry_paste_fallback_offset"] = (int(offset[0]), int(offset[1]))
    if policy.get("maxTextLength") is not None:
        if not isinstance(policy["maxTextLength"], int):
            raise ConfigError("policy.maxTextLength 必须是整数")
        values["max_text_length"] = policy["maxTextLength"]
    if policy.get("maxImages") is not None:
        if not isinstance(policy["maxImages"], int):
            raise ConfigError("policy.maxImages 必须是整数")
        values["max_images"] = policy["maxImages"]
    timeouts = desktop.get("timeouts")
    if isinstance(timeouts, Mapping):
        mapping = {
            "status": "status_timeout",
            "prepare": "prepare_timeout",
            "click": "click_timeout",
            "verify": "verify_timeout",
            "screenshot": "screenshot_timeout",
        }
        for src, dst in mapping.items():
            if timeouts.get(src) is not None:
                if not isinstance(timeouts[src], (int, float)) or isinstance(timeouts[src], bool):
                    raise ConfigError(f"desktopExecutor.timeouts.{src} 必须是数字")
                values[dst] = float(timeouts[src])
    return ExecutorConfig(**values)


def load_config_file(path: str) -> ExecutorConfig:
    """读取 JSON 配置文件；不存在或非法时抛 ConfigError。"""
    candidate = os.path.abspath(path)
    try:
        raw_text = Path(candidate).read_text(encoding="utf-8-sig")
    except OSError as exc:
        raise ConfigError(f"无法读取配置文件 {path}：{exc}") from exc
    try:
        raw = json.loads(raw_text)
    except json.JSONDecodeError as exc:
        raise ConfigError(f"配置文件不是合法 JSON：{exc}") from exc
    config = config_from_mapping(raw, base_dir=os.getcwd())
    config.validate()
    return config
