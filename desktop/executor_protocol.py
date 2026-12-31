from __future__ import annotations

import datetime as _dt
import re
import sys
from dataclasses import dataclass, field
from typing import Any, Mapping


VERSION = "0.1.0"
DEFAULT_HOST = "127.0.0.1"
DEFAULT_PORT = 18765
DEFAULT_SUPPORTED_VERSIONS = ("4.1.10.27",)
QUIET_PREPARE_VERSION = "4.2.0.13"
QUIET_SUBMIT_VERSIONS = ("4.2.1.11", "4.2.2.14")
QUIET_PREPARE_VERSIONS = (QUIET_PREPARE_VERSION, *QUIET_SUBMIT_VERSIONS)
QUIET_SUPPORTED_VERSIONS = (*DEFAULT_SUPPORTED_VERSIONS, *QUIET_PREPARE_VERSIONS)


# 协议只允许回环地址；localhost 在内部统一映射为 127.0.0.1 绑定。
ALLOWED_HOSTS = frozenset({"127.0.0.1", "localhost", "::1"})
LOOPBACK_BIND_HOST = "127.0.0.1"


# 协议文档表格只列出 PREPARE_ONLY / APPROVAL_REQUIRED；
# POLICY_AUTONOMOUS 是 TypeScript 侧配置枚举的合法值，桌面执行器只把它当作
# “禁止点击发表”的模式（绝不放大权限）。
PUBLISH_MODES = frozenset({"PREPARE_ONLY", "APPROVAL_REQUIRED", "POLICY_AUTONOMOUS"})
CLI_PUBLISH_MODES = ("PREPARE_ONLY", "APPROVAL_REQUIRED", "POLICY_AUTONOMOUS")
PUBLISH_MODE_APPROVAL_REQUIRED = "APPROVAL_REQUIRED"
SUBMIT_MODES = PUBLISH_MODES - {"PREPARE_ONLY"}
VISIBILITIES = frozenset({"PUBLIC", "PRIVATE", "PARTIAL"})


# 可见范围到微信中文界面文案的映射；PARTIAL 需要额外名单，真实驱动未实现时会拒绝。
VISIBILITY_LABELS = {
    "PUBLIC": ("公开", "公开可见", "所有朋友"),
    "PRIVATE": ("私密", "仅自己", "仅自己可见"),
    "PARTIAL": ("部分可见", "部分朋友", "指定朋友"),
}


# 契约中的错误码（第 4 节）。
PROTOCOL_ERROR_CODES = frozenset(
    {
        "UNAUTHORIZED",
        "BAD_REQUEST",
        "INTERACTIVE_DESKTOP_UNAVAILABLE",
        "WECHAT_NOT_RUNNING",
        "WECHAT_NOT_LOGGED_IN",
        "ACCOUNT_MISMATCH",
        "CLIENT_VERSION_UNSUPPORTED",
        "WINDOW_NOT_FOUND",
        "WINDOW_BLOCKED",
        "UPLOAD_FAILED",
        "CONTENT_CHANGED",
        "PREVIEW_NOT_FOUND",
        "PUBLISH_MODE_DISABLED",
        "APPROVAL_REQUIRED",
        "ALREADY_SUBMITTED",
        "UNCERTAIN",
        "EXECUTOR_BUSY",
        "INTERNAL_ERROR",
    }
)
EXTRA_ERROR_CODES = frozenset(
    {
        "CANCELLED",
        "NOT_FOUND",
        "METHOD_NOT_ALLOWED",
        # TypeScript 侧错误码：GUI Automation 依赖缺失或控件树未验证时使用。
        "DESKTOP_UNSUPPORTED",
        "UIA_UNAVAILABLE",
        # 几何驱动（opt-in）错误码：管理员权限 / OCR 不可用 / OCR 超时。
        "PRIVILEGE_REQUIRED",
        "OCR_UNAVAILABLE",
        "OCR_TIMEOUT",
    }
)
ALL_ERROR_CODES = PROTOCOL_ERROR_CODES | EXTRA_ERROR_CODES


# 错误码默认是否可重试（与协议表格一致）。
RETRYABLE_ERROR_CODES = frozenset(
    {
        "INTERACTIVE_DESKTOP_UNAVAILABLE",
        "WECHAT_NOT_RUNNING",
        "WECHAT_NOT_LOGGED_IN",
        "WINDOW_NOT_FOUND",
        "WINDOW_BLOCKED",
        "UPLOAD_FAILED",
        "EXECUTOR_BUSY",
        "CANCELLED",
        "OCR_TIMEOUT",
    }
)


# 驱动类型：uia（默认，RealWechatDriver）或 geometry（opt-in，微信 4.x 几何/像素）。
DRIVERS = frozenset({"uia", "geometry"})
GEOMETRY_DRIVER = "geometry"


# 输入边界
MAX_BODY_BYTES = 8 * 1024 * 1024
MAX_TEXT_LENGTH = 2000
MAX_ASSETS = 9
MAX_ID_LENGTH = 128
MAX_PATH_LENGTH = 1024
MAX_WARNINGS = 32
MAX_CONTENT_HASH_LENGTH = 64
TOKEN_MIN_LENGTH = 32


# 允许的标识符（taskId / attemptId / approvalId / accountId 的保守白名单）。
# 中文、空格、路径分隔符一律拒绝，避免拼接截图路径时逃逸或注入。
ID_PATTERN = re.compile(r"^[A-Za-z0-9._:-]{1,%d}$" % MAX_ID_LENGTH)
CONTENT_HASH_PATTERN = re.compile(r"^[a-fA-F0-9]{64}$")
VERSION_PATTERN = re.compile(r"^\d+(?:\.\d+){1,3}$")


# 日志脱敏：以下字段名（或包含这些片段）的值绝不写入日志。
SENSITIVE_KEY_FRAGMENTS = (
    "token",
    "authorization",
    "secret",
    "password",
    "cookie",
    "text",
    "content",
    "body",
    "asset_paths",
    "assetpaths",
    "screenshot_dir",
)
RICH_LOG_TEXT_LIMIT = 120


class ConfigError(ValueError):
    """启动配置不合法（不得开始监听）。"""


class PathGuardError(ValueError):
    """请求中的路径越界或指向不允许的对象。"""


class ExecutorError(Exception):
    """带协议错误码的执行器异常；server.py 会把它转换成 JSON 失败信封。"""

    def __init__(
        self,
        code: str,
        message: str,
        *,
        retryable: bool | None = None,
        details: Mapping[str, Any] | None = None,
    ) -> None:
        if code not in ALL_ERROR_CODES:
            # 这是开发期错误：未知错误码说明代码与协议不一致，尽早暴露。
            raise ValueError(f"未知错误码：{code}")
        super().__init__(message)
        self.code = code
        self.message = message
        self.retryable = RETRYABLE_ERROR_CODES.__contains__(code) if retryable is None else bool(retryable)
        self.details = dict(details or {})

    def to_dict(self) -> dict[str, Any]:
        return {
            "errorCode": self.code,
            "message": self.message,
            "retryable": self.retryable,
        }

    def __str__(self) -> str:  # pragma: no cover - 调试用
        return f"[{self.code}] {self.message}"


@dataclass
class WechatInstallation:
    """微信客户端安装信息；未找到可执行文件时 installed=False。"""

    installed: bool = False
    exe_path: str | None = None
    version: str | None = None
    notes: list[str] = field(default_factory=list)


@dataclass
class WechatStatus:
    """GET /wechat/status 的数据模型（camelCase 由 to_dict 输出）。"""

    running: bool = False
    logged_in: bool = False
    account_id: str | None = None
    version: str | None = None
    interactive: bool = True
    locked: bool = False
    supported: bool = False
    window_title: str | None = None
    dpi_scale: float | None = None
    notes: list[str] = field(default_factory=list)

    def to_dict(self) -> dict[str, Any]:
        return {
            "running": self.running,
            "loggedIn": self.logged_in,
            "accountId": self.account_id,
            "version": self.version,
            "interactive": self.interactive,
            "locked": self.locked,
            "supported": self.supported,
            "windowTitle": self.window_title,
            "dpiScale": self.dpi_scale,
            "notes": list(self.notes),
        }


@dataclass
class Verification:
    """发布后核验结果（对应 PublishVerification）。"""

    verified: bool = False
    method: str = "uia-list-readback"
    published_at: str | None = None
    visible_text: str | None = None
    image_count: int | None = None
    evidence_path: str | None = None
    notes: list[str] = field(default_factory=list)

    def to_dict(self) -> dict[str, Any]:
        return {
            "verified": self.verified,
            "method": self.method,
            "publishedAt": self.published_at,
            "visibleText": self.visible_text,
            "imageCount": self.image_count,
            "evidencePath": self.evidence_path,
            "notes": list(self.notes),
        }


def redact_value(value: Any, *, key: str = "") -> Any:
    """按字段名/类型脱敏单个日志值。"""
    lowered = key.lower()
    if any(fragment in lowered for fragment in SENSITIVE_KEY_FRAGMENTS):
        return "***"
    if isinstance(value, str):
        # 形似 token 的长十六进制串也脱敏，避免调用方把 token 塞进 message。
        if re.fullmatch(r"[A-Fa-f0-9]{32,}", value):
            return "***"
        if len(value) > RICH_LOG_TEXT_LIMIT:
            return value[:RICH_LOG_TEXT_LIMIT] + "…"
        return value
    if isinstance(value, Mapping):
        return {str(k): redact_value(v, key=str(k)) for k, v in value.items()}
    if isinstance(value, (list, tuple)):
        return [redact_value(item) for item in value]
    return value


def redact_meta(meta: Mapping[str, Any] | None) -> dict[str, Any]:
    if not meta:
        return {}
    return {str(key): redact_value(value, key=str(key)) for key, value in meta.items()}


def redact_text(text: str, token: str | None = None) -> str:
    """从任意文案中移除 token；用于错误消息与日志兜底。"""
    if token:
        text = text.replace(token, "***")
    return text


def utc_now() -> _dt.datetime:
    return _dt.datetime.now(tz=_dt.timezone.utc)


def utc_now_iso() -> str:
    return utc_now().isoformat(timespec="seconds").replace("+00:00", "Z")


def normalize_text(value: str) -> str:
    """正文比对归一化：统一换行、去掉每行尾部空白与首尾空白。

    与 ``src/domain/ids.ts`` 的 ``normalizeText`` 保持一致，避免两侧比对口径不同。
    """
    if not isinstance(value, str):
        return ""
    lines = value.replace("\r\n", "\n").replace("\r", "\n").split("\n")
    return "\n".join(line.rstrip(" \t") for line in lines).strip()


def require_text_field(payload: Mapping[str, Any], key: str, *, required: bool = True) -> str:
    value = payload.get(key)
    if value is None:
        if required:
            raise ExecutorError("BAD_REQUEST", f"缺少必填字段 {key}")
        return ""
    if not isinstance(value, str):
        raise ExecutorError("BAD_REQUEST", f"字段 {key} 必须是字符串")
    if len(value) > MAX_TEXT_LENGTH:
        raise ExecutorError("BAD_REQUEST", f"字段 {key} 过长（最多 {MAX_TEXT_LENGTH} 字符）")
    return value


def require_id_field(payload: Mapping[str, Any], key: str) -> str:
    value = payload.get(key)
    if not isinstance(value, str) or not value.strip():
        raise ExecutorError("BAD_REQUEST", f"字段 {key} 必须是非空字符串")
    value = value.strip()
    if len(value) > MAX_ID_LENGTH:
        raise ExecutorError("BAD_REQUEST", f"字段 {key} 过长")
    if not ID_PATTERN.match(value):
        raise ExecutorError("BAD_REQUEST", f"字段 {key} 含非法字符（只允许字母、数字、._:-）")
    return value


def require_content_hash(payload: Mapping[str, Any], key: str = "contentHash") -> str:
    value = payload.get(key)
    if not isinstance(value, str) or not CONTENT_HASH_PATTERN.match(value):
        raise ExecutorError("BAD_REQUEST", "contentHash 必须是 64 位十六进制字符串")
    return value.lower()


def require_visibility(payload: Mapping[str, Any], key: str = "visibility") -> str:
    value = payload.get(key)
    if not isinstance(value, str) or value.upper() not in VISIBILITIES:
        raise ExecutorError("BAD_REQUEST", "visibility 必须是 PUBLIC / PRIVATE / PARTIAL")
    return value.upper()


def is_windows() -> bool:
    return sys.platform.startswith("win")
