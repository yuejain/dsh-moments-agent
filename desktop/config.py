"""桌面执行器共享配置、错误码、路径安全与脱敏工具。

设计约束：
- 本模块不导入 pywinauto / comtypes，也不在 import 阶段调用 Windows API，
  这样在未安装 UI Automation 依赖的机器上仍可导入、可测试；
- 代码标识符使用英文，用户可见文案使用简体中文；
- 错误码与 docs/architecture/desktop-executor-protocol.md 第 4 节保持一致。
  额外补充三个“传输层/本地扩展”错误码（README 中已说明，不改变协议主表语义）：
  CANCELLED（取消进行中的 prepare）、NOT_FOUND（HTTP 404）、METHOD_NOT_ALLOWED（HTTP 405）。
- 路径安全：只允许访问显式配置的根目录内部；拒绝 ``..`` 逃逸、绝对路径越界、
  符号链接/重解析点、NTFS 备用数据流（ADS）。
"""
from __future__ import annotations

from typing import Any
from .config_loader import (
    _config_from_flat,
    _config_from_nested_moments,
    config_from_mapping,
    load_config_file,
)
from .executor_paths import (
    assert_no_reparse_chain,
    ensure_directory_under,
    is_within,
    load_or_create_token,
    normalize_path,
    read_token_file,
    resolve_under,
    restrict_file_permissions,
    safe_filename_component,
    validate_token,
    write_token_file,
)
from .executor_protocol import (
    ALLOWED_HOSTS,
    ALL_ERROR_CODES,
    CLI_PUBLISH_MODES,
    CONTENT_HASH_PATTERN,
    ConfigError,
    DEFAULT_HOST,
    DEFAULT_PORT,
    DEFAULT_SUPPORTED_VERSIONS,
    DRIVERS,
    EXTRA_ERROR_CODES,
    ExecutorError,
    GEOMETRY_DRIVER,
    ID_PATTERN,
    LOOPBACK_BIND_HOST,
    MAX_ASSETS,
    MAX_BODY_BYTES,
    MAX_CONTENT_HASH_LENGTH,
    MAX_ID_LENGTH,
    MAX_PATH_LENGTH,
    MAX_TEXT_LENGTH,
    MAX_WARNINGS,
    PROTOCOL_ERROR_CODES,
    PUBLISH_MODES,
    PUBLISH_MODE_APPROVAL_REQUIRED,
    PathGuardError,
    QUIET_PREPARE_VERSION,
    QUIET_PREPARE_VERSIONS,
    QUIET_SUPPORTED_VERSIONS,
    RETRYABLE_ERROR_CODES,
    RICH_LOG_TEXT_LIMIT,
    SENSITIVE_KEY_FRAGMENTS,
    TOKEN_MIN_LENGTH,
    VERSION,
    VERSION_PATTERN,
    VISIBILITIES,
    VISIBILITY_LABELS,
    Verification,
    WechatInstallation,
    WechatStatus,
    is_windows,
    normalize_text,
    redact_meta,
    redact_text,
    redact_value,
    require_content_hash,
    require_id_field,
    require_text_field,
    require_visibility,
    utc_now,
    utc_now_iso,
)
from .executor_settings import ExecutorConfig


def describe_config(config: ExecutorConfig) -> dict[str, Any]:
    """安全配置摘要：绝不包含 token 内容。"""
    return {
        "version": VERSION,
        "host": config.host,
        "port": config.port,
        "mode": config.mode,
        "allowPublish": config.allow_publish,
        "effectiveAllowPublish": config.effective_allow_publish,
        "screenshotDir": config.screenshot_dir,
        "assetRoots": list(config.asset_roots),
        "expectedAccountConfigured": bool(config.expected_account_id),
        "trustedAccountSource": config.trusted_account_source,
        "assumedClientVersion": config.assumed_client_version,
        "supportedVersions": list(config.supported_versions),
        "driver": config.driver,
        "geometryAllowPublish": config.geometry_allow_publish,
        "geometryBackgroundCapture": config.geometry_background_capture,
        "geometryBackgroundInput": config.geometry_background_input,
        "geometryQuietMode": config.geometry_quiet_mode,
        "geometryNormalizeWindow":config.geometry_normalize_window,
        "geometryRequireAdmin": config.geometry_require_admin,
        "standardWindowSize": [1200, 900],
        "windowNormalizeMode": "physical-pixels",
        "pasteFallbackOffset": list(config.geometry_paste_fallback_offset),
        "effectiveGeometryPublish": config.effective_geometry_publish,
        "ocrPythonConfigured": bool(config.ocr_python),
        "maxPublishClickRetries": config.max_publish_click_retries,
        "retryBackoffSeconds": config.retry_backoff_seconds,
        "uiaDependency": "未检测（由驱动在运行时惰性导入）",
    }
