"""Configuration defaults and the proposed change set."""

from __future__ import annotations

import re
from dataclasses import dataclass, field
from datetime import datetime
from pathlib import Path


PLUGIN_ID = "dsh-moments-agent"
PATCH_FILE_NAME = "cordis.patch.yml"
PROJECT_ROOT = Path(__file__).resolve().parents[2]

DEFAULT_PUBLISH_MODE = "PREPARE_ONLY"
DEFAULT_OWNER_CHANNEL = "manual"
DEFAULT_LLM_PROVIDER = "deepseek-account"
DEFAULT_LLM_MODEL = "deepseek-flash"
DEFAULT_HOOK_BASE_URL = "http://127.0.0.1:11230"
DEFAULT_DESKTOP_EXECUTOR_BASE_URL = "http://127.0.0.1:18765"
DEFAULT_ADMIN_PORT = 18766
DEFAULT_ADMIN_TOKEN_FILE = "data/admin-token.txt"
READER_STATUS_PATH = "/api/v1/reader/status"
READER_TIMEOUT_SECONDS = 3.0
MAX_PATCH_BYTES = 2 * 1024 * 1024
MAX_JSON_BYTES = 1024 * 1024
MAX_TEXT_FIELD = 512

_ENTRY_ID_TEMPLATE = r"^- id: ['\"]?{entry_id}['\"]?[ \t]*(?:#.*)?$"
_LITERAL_LINE_RE = re.compile(r"^( +)([A-Za-z][A-Za-z0-9_]*):(.*)$")
_WXID_RE = re.compile(r"wxid_[A-Za-z0-9_-]+")


class AutoConfigError(ValueError):
    """自动配置前置条件 / 写入错误（中文 message，可直接展示；绝不含令牌）。

    继承 ``ValueError``：客户端服务端现有「ValueError → HTTP 400」映射可直接复用。
    写入失败时保证原文件不产生部分写入。
    """

    def user_message(self) -> str:
        return str(self)


# ---------------------------------------------------------------------------
# 计划对象
# ---------------------------------------------------------------------------


@dataclass
class AutoConfigPlan:
    """一次自动配置的检测结果与待写入内容。

    契约字段见 docs/operations/AUTO_SETUP.md；另外几个带默认值的字段只供
    ``apply_plan`` / ``public_summary`` 内部使用（客户端不要构造本对象）。
    """

    profile: str = ""
    patchPath: str = ""
    existed: bool = False
    block: str = ""
    changedFields: list[str] = field(default_factory=list)
    detected: dict = field(default_factory=dict)
    warnings: list[str] = field(default_factory=list)
    errors: list[str] = field(default_factory=list)
    backupPath: str | None = None

    # -- 内部字段：不直接返回给浏览器，经 public_summary 脱敏后输出 --
    dataDir: str = ""
    desktopAccountPath: str | None = None
    desktopAccountValue: str = ""
    desktopAccountAction: str = "none"
    generatedAt: datetime | None = None
    projectRoot: str = ""
    userHome: str = ""
    applied: bool = False
