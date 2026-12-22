"""Mask personal identifiers and prepare the public plan summary."""

from __future__ import annotations

import re

from client.autosetup.detection import _safe_text
from client.autosetup.model import AutoConfigPlan, _WXID_RE


def _mask_wxid(value: str) -> str:
    def replace(match: re.Match) -> str:
        raw = match.group(0)
        # 已经掩码过的（wxid_xxx***）不再二次掩码，保证摘要幂等。
        if value[match.end() :].startswith("***"):
            return raw
        return raw[:6] + "***" if len(raw) > 6 else "***"

    return _WXID_RE.sub(replace, value)


def _mask_identifier(value) -> str:
    text = _safe_text(value)
    if not text:
        return ""
    if text.startswith("wxid_"):
        return _mask_wxid(text)
    if len(text) > 2:
        return text[:2] + "***"
    return text[0] + "***"


def _redact_home(text: str, home: str) -> str:
    if not home:
        return text
    variants = {home, home.replace("\\", "/"), home.replace("/", "\\")}
    for variant in sorted(variants, key=len, reverse=True):
        if not variant:
            continue
        text = re.sub(
            re.escape(variant) + r"(?=$|[\\/])", "~", text, flags=re.IGNORECASE
        )
    return text


def _sanitize_value(value, home: str):
    if isinstance(value, str):
        return _mask_wxid(_redact_home(value, home))
    if isinstance(value, list):
        return [_sanitize_value(item, home) for item in value]
    if isinstance(value, tuple):
        return [_sanitize_value(item, home) for item in value]
    if isinstance(value, dict):
        return {str(key): _sanitize_value(item, home) for key, item in value.items()}
    return value


def public_summary(plan: AutoConfigPlan) -> dict:
    """JSON 安全、脱敏后的计划摘要（供 CLI / HTTP 返回）。

    home 目录替换为 ``~``；wxid 只保留前 6 位 + ``***``；令牌正文从不出现在任何字段。
    """
    home = plan.userHome or ""
    summary = {
        "profile": plan.profile,
        "patchPath": plan.patchPath,
        "existed": bool(plan.existed),
        "block": plan.block,
        "changedFields": list(plan.changedFields),
        "detected": plan.detected,
        "warnings": list(plan.warnings),
        "errors": list(plan.errors),
        "backupPath": plan.backupPath,
        "dataDir": plan.dataDir,
        "desktopAccountPath": plan.desktopAccountPath,
        "desktopAccountAction": plan.desktopAccountAction,
        "applied": bool(plan.applied),
        "restartRequired": bool(plan.applied),
    }
    return _sanitize_value(summary, home)


# ---------------------------------------------------------------------------
# 检测主体
# ---------------------------------------------------------------------------


def _changed_fields(existing: dict, generated: dict) -> list[str]:
    changed = []
    for name, value in generated.items():
        if value is None:
            continue
        if name in existing and existing[name] != value:
            changed.append(name)
    return changed


def _display_generated_value(name: str, value) -> str:
    if isinstance(value, bool):
        return "true" if value else "false"
    if name in ("wechatAgent.account", "wechatAgent.ownerWxid"):
        return _mask_identifier(value)
    return str(value)


def _display_existing_value(name: str, value) -> str:
    return _display_generated_value(name, value)
