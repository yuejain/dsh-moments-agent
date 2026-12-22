"""Back up and atomically apply an approved configuration plan."""

from __future__ import annotations

import codecs
import os
from datetime import datetime
from pathlib import Path

from client.autosetup.detection import _forward_slashes, _safe_text
from client.autosetup.model import AutoConfigError, AutoConfigPlan
from client.autosetup.patch import merge_patch_text


def _backup_path_for(patch_path: Path, when: datetime | None) -> Path:
    stamp = (when or datetime.now()).strftime("%Y%m%d-%H%M%S")
    candidate = patch_path.with_name(f"{patch_path.name}.{stamp}.bak")
    if not candidate.exists():
        return candidate
    for index in range(1, 100):
        alternative = patch_path.with_name(f"{patch_path.name}.{stamp}-{index}.bak")
        if not alternative.exists():
            return alternative
    raise AutoConfigError("备份文件过多，已取消写入；请清理旧的 .bak 文件后重试。")


def _atomic_write_bytes(path: Path, data: bytes) -> None:
    temporary = path.with_name(f"{path.name}.tmp-{os.getpid()}")
    try:
        with open(temporary, "wb") as handle:
            handle.write(data)
            handle.flush()
            os.fsync(handle.fileno())
        os.replace(temporary, path)
    except OSError as exc:
        try:
            if temporary.exists():
                temporary.unlink()
        except OSError:
            pass
        raise AutoConfigError(
            f"写入 {path.name} 失败（{type(exc).__name__}），原文件未修改。"
        ) from None


def _apply_desktop_account(plan: AutoConfigPlan) -> None:
    """可选写入 <data>/desktop-account.txt；已有不同内容不覆盖，只 warning。"""
    if not plan.desktopAccountValue or not plan.desktopAccountPath:
        plan.desktopAccountAction = "none"
        return
    path = Path(plan.desktopAccountPath)
    try:
        if path.is_file():
            existing = _safe_text(path.read_text(encoding="utf-8-sig"), 1024)
            if existing == plan.desktopAccountValue:
                plan.desktopAccountAction = "unchanged"
            else:
                plan.desktopAccountAction = "keep"
                plan.warnings.append(
                    "已有 desktop-account.txt 内容与检测到的账号目录不同，已保留现有文件（未覆盖）。"
                )
            return
        if path.exists():
            plan.desktopAccountAction = "keep"
            plan.warnings.append("desktop-account.txt 路径已存在但不是普通文件，未写入账号目录。")
            return
        path.parent.mkdir(parents=True, exist_ok=True)
        _atomic_write_bytes(path, (plan.desktopAccountValue + "\n").encode("utf-8"))
        plan.desktopAccountAction = "created"
    except (OSError, UnicodeDecodeError, AutoConfigError):
        # 账号文件是可选项：失败不推翻已经写入成功的插件配置。
        plan.desktopAccountAction = "keep"
        plan.warnings.append("无法写入 desktop-account.txt（权限或路径问题），已跳过；不影响插件配置。")


def apply_plan(plan: AutoConfigPlan, *, backup: bool = True) -> AutoConfigPlan:
    """备份并原子写入计划；前置条件错误抛 ``AutoConfigError``，绝不部分写入。"""
    if not isinstance(plan, AutoConfigPlan):
        raise AutoConfigError("内部错误：无效的自动配置计划")
    if plan.errors:
        raise AutoConfigError("；".join(str(item) for item in plan.errors))
    if not plan.block:
        raise AutoConfigError("没有可写入的配置块，请先重新检测。")
    patch_path = Path(plan.patchPath)
    if not patch_path.is_file():
        raise AutoConfigError(f"profile 配置文件不存在：{patch_path}")
    try:
        original_bytes = patch_path.read_bytes()
        original_text = original_bytes.decode("utf-8-sig")
    except (OSError, UnicodeDecodeError) as exc:
        raise AutoConfigError(
            f"无法读取 profile 配置文件（{type(exc).__name__}），已取消写入。"
        ) from None
    merged = merge_patch_text(original_text, plan.block)

    backup_path: Path | None = None
    if backup:
        backup_path = _backup_path_for(patch_path, plan.generatedAt)
        _atomic_write_bytes(backup_path, original_bytes)

    has_bom = original_bytes.startswith(codecs.BOM_UTF8)
    output = merged.encode("utf-8")
    if has_bom:
        output = codecs.BOM_UTF8 + output
    _atomic_write_bytes(patch_path, output)

    plan.backupPath = _forward_slashes(backup_path) if backup_path else None
    plan.applied = True
    _apply_desktop_account(plan)
    plan.warnings.append("配置已写入；请重启 DSH 插件（或重启 DSH）后生效。")
    return plan
