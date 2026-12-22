"""DSH Moments Agent 自动配置核心。

给「其他用户的机器」用：检测本机 DSH profile / WeChatAgent / Reader 环境，
生成一条 ``- id: dsh-moments-agent`` 的 YAML 配置块，预览后由用户显式确认写入。

安全边界（与 ``docs/operations/AUTO_SETUP.md`` 一致）：

- 纯标准库；不执行 YAML 求值、不解析 ``!!js``；只做行级定位与受限字面量读取；
- 令牌正文**只在内存中**用于一次回环 GET，不进入计划、警告、日志、JSON 或配置块；
- 默认 dry-run；只有 ``apply_plan`` / ``--apply`` 才写文件，写前备份、临时文件 +
  ``os.replace`` 原子替换；
- 只允许写入选中的 DSH profile 的 ``cordis.patch.yml`` 与插件数据目录下的
  ``desktop-account.txt``；不写用户目录其他位置；
- 服务器地址只接受 ``127.0.0.1`` / ``localhost`` / ``::1`` 回环 http 地址。

CLI::

    python -X utf8 -m client.auto_configure            # 只预览
    python -X utf8 -m client.auto_configure --apply    # 备份并写入
    python -X utf8 -m client.auto_configure --apply --json
    python -X utf8 client/auto_configure.py ...        # 直接运行也支持

``server.py`` / 客户端向导可以复用 ``build_plan`` / ``apply_plan`` /
``public_summary`` / ``AutoConfigError``，不要自己解析 YAML。
"""

from __future__ import annotations

import sys
from pathlib import Path

if __package__ in (None, ""):
    sys.path.insert(0, str(Path(__file__).resolve().parent.parent))

import argparse
import json
from datetime import datetime

from client.autosetup.detection import (
    _detect_llm,
    _detect_wechat_agent,
    _forward_slashes,
    _resolve_plugin_root,
    _safe_text,
    _select_profile,
)
from client.autosetup.files import apply_plan
from client.autosetup.model import (
    AutoConfigError,
    AutoConfigPlan,
    DEFAULT_ADMIN_PORT,
    DEFAULT_ADMIN_TOKEN_FILE,
    DEFAULT_DESKTOP_EXECUTOR_BASE_URL,
    DEFAULT_HOOK_BASE_URL,
    DEFAULT_LLM_MODEL,
    DEFAULT_LLM_PROVIDER,
    DEFAULT_OWNER_CHANNEL,
    DEFAULT_PUBLISH_MODE,
    MAX_JSON_BYTES,
    MAX_PATCH_BYTES,
    MAX_TEXT_FIELD,
    PATCH_FILE_NAME,
    PLUGIN_ID,
    PROJECT_ROOT,
    READER_STATUS_PATH,
    READER_TIMEOUT_SECONDS,
)
from client.autosetup.patch import (
    _entry_indexes,
    _structure_error,
    merge_patch_text,
    read_entry_literals,
    render_block,
)
from client.autosetup.summary import (
    _changed_fields,
    _display_existing_value,
    _display_generated_value,
    _mask_identifier,
    public_summary,
)
from client.discovery import discover


def _home_dir() -> Path:
    return Path.home()


def _list_processes():
    """默认进程枚举；失败由 build_plan 降级处理。"""
    from desktop.window_locator import WindowLocator

    return WindowLocator().list_processes()

def _desktop_account_plan(plan: AutoConfigPlan) -> None:
    """预先判断 desktop-account.txt 的处理方式（真正写入在 apply_plan 里复核）。"""
    if not plan.desktopAccountValue:
        plan.desktopAccountAction = "none"
        return
    path = Path(plan.desktopAccountPath or "")
    try:
        if path.is_file():
            existing = _safe_text(path.read_text(encoding="utf-8-sig"), 1024)
            if existing == plan.desktopAccountValue:
                plan.desktopAccountAction = "unchanged"
            else:
                plan.desktopAccountAction = "keep"
                plan.warnings.append(
                    "已有 desktop-account.txt 内容与检测到的账号目录不同，将保留现有文件不覆盖。"
                )
            return
        if path.exists():
            plan.desktopAccountAction = "keep"
            plan.warnings.append("desktop-account.txt 路径已存在但不是普通文件，将不写入账号目录。")
            return
        plan.desktopAccountAction = "create"
    except (OSError, UnicodeDecodeError):
        plan.desktopAccountAction = "keep"
        plan.warnings.append("无法检查 desktop-account.txt 状态，将不写入账号目录。")


def _build_detected(
    *,
    profile_name: str,
    available_profiles: list[str],
    plugin_root: str,
    data_dir: str,
    data_dir_source: str,
    existed: bool,
    llm: dict,
    wechat: dict,
    admin_port: int,
    admin_token_file: str,
    desktop_account_path: str | None,
    desktop_account_action: str,
) -> dict:
    wechat_summary = None
    if wechat.get("found"):
        wechat_summary = {
            "enabled": bool(wechat.get("enabled")),
            "dataDir": wechat.get("dataDir"),
            "readerBaseUrl": wechat.get("readerBaseUrl"),
            "hookBaseUrl": wechat.get("hookBaseUrl"),
            "readerConfigPath": wechat.get("readerConfigPath"),
            "hookTokenFile": wechat.get("hookTokenFile"),
            "account": _mask_identifier(wechat.get("account")),
            "ownerWxid": _mask_identifier(wechat.get("ownerWxid")),
            "accountDirectory": _mask_identifier(wechat.get("accountDirectory")),
            "readerStatus": wechat.get("readerStatus"),
            "ports": dict(wechat.get("ports") or {}),
        }
    return {
        "profile": profile_name,
        "availableProfiles": available_profiles,
        "patchExisted": bool(existed),
        "pluginRoot": plugin_root,
        "dataDir": data_dir,
        "dataDirSource": data_dir_source,
        "llm": dict(llm),
        "wechatAgent": wechat_summary,
        "adminServer": {"port": int(admin_port), "tokenFile": admin_token_file},
        "desktopAccountPath": desktop_account_path,
        "desktopAccountAction": desktop_account_action,
    }


def build_plan(
    project_root,
    *,
    profile: str | None = None,
    user_home=None,
    environment=None,
    processes=None,
    fetch=None,
    now=None,
) -> AutoConfigPlan:
    """检测本机环境并生成计划；预期内的失败写入 ``plan.errors``，不抛异常。

    ``processes`` / ``environment`` / ``fetch`` / ``now`` 仅用于测试注入；
    真实调用传 ``None``（本机进程、真实环境变量、真实回环探测、当前时间）。
    """
    try:
        root = Path(project_root).expanduser().resolve()
    except (OSError, ValueError, TypeError):
        root = PROJECT_ROOT
    home_path = Path(user_home).expanduser() if user_home is not None else _home_dir()
    try:
        home_path = home_path.resolve()
    except OSError:
        pass
    plan = AutoConfigPlan(
        projectRoot=_forward_slashes(root),
        userHome=str(home_path),
        generatedAt=now if isinstance(now, datetime) else datetime.now(),
    )
    warnings = plan.warnings

    process_list = None if processes is None else list(processes)
    if process_list is None:
        try:
            process_list = list(_list_processes())
        except Exception as exc:  # 进程枚举失败不阻断（已知安装位置仍可检测）
            process_list = []
            warnings.append(
                f"无法枚举本机进程（{type(exc).__name__}），继续使用已知安装位置检测。"
            )
    try:
        discovered = discover(
            root, user_home=home_path, processes=process_list, environment=environment
        )
    except Exception as exc:
        discovered = {}
        plan.errors.append(f"本机环境探测失败（{type(exc).__name__}），无法生成配置。")
    if not isinstance(discovered, dict):
        discovered = {}
        plan.errors.append("本机环境探测返回了无效结果，无法生成配置。")

    discovered_profiles = discovered.get("profiles")
    profile_items = (
        [item for item in discovered_profiles if isinstance(item, dict)]
        if isinstance(discovered_profiles, list)
        else []
    )
    available_profiles = sorted(
        str(item.get("name")) for item in profile_items if isinstance(item.get("name"), str)
    )
    selected, selection_error = _select_profile(profile_items, profile, warnings)
    if selection_error:
        plan.errors.append(selection_error)
    if selected is None:
        plan.detected = {
            "availableProfiles": available_profiles,
            "profile": "",
        }
        if not available_profiles:
            plan.detected["hint"] = "请先安装并启动 DSH，确保 ~/.dsh/profiles/<profile>/ 存在。"
        return plan

    profile_name = str(selected.get("name"))
    plan.profile = profile_name
    profile_path_text = _safe_text(selected.get("path"), 2048)
    if not profile_path_text:
        plan.errors.append("选中的 profile 路径无效，无法定位 cordis.patch.yml。")
        return plan
    profile_dir = Path(profile_path_text)
    patch_path = profile_dir / PATCH_FILE_NAME
    plan.patchPath = _forward_slashes(patch_path)

    if not patch_path.is_file():
        plan.errors.append(
            f"profile {profile_name} 缺少 cordis.patch.yml：{patch_path}；"
            "请先启动一次 DSH 生成该文件，或按 docs/operations/AUTO_SETUP.md 手工创建。"
        )
        return plan

    existing = {}
    patch_text: str | None = None
    try:
        if patch_path.stat().st_size > MAX_PATCH_BYTES:
            plan.errors.append("cordis.patch.yml 过大（超过 2MB），为安全起见拒绝自动修改。")
        else:
            patch_text = patch_path.read_text(encoding="utf-8-sig")
    except (OSError, UnicodeDecodeError) as exc:
        plan.errors.append(f"无法读取 cordis.patch.yml（{type(exc).__name__}），已取消自动配置。")

    if patch_text is not None:
        lines = patch_text.splitlines()
        structure_error = _structure_error(lines)
        if structure_error:
            plan.errors.append(
                f"{structure_error}；文件结构无法安全识别，请按 docs/operations/AUTO_SETUP.md 手工配置。"
            )
        entries = _entry_indexes(lines)
        plan.existed = len(entries) > 0
        if len(entries) > 1:
            plan.errors.append(
                f"profile 中存在 {len(entries)} 个 {PLUGIN_ID} 条目，无法确定替换哪一个；请先手工合并。"
            )
        existing = read_entry_literals(patch_text)

    plugin_root, data_dir_source = _resolve_plugin_root(profile_dir, root, warnings)
    try:
        plugin_root = plugin_root.resolve()
    except OSError:
        pass
    data_dir = (plugin_root / "data").resolve()
    data_dir_display = _forward_slashes(data_dir)
    plan.dataDir = data_dir_display

    wechat = _detect_wechat_agent(discovered, fetch, warnings)
    llm = _detect_llm(wechat, patch_text, warnings)

    block = render_block(
        data_dir=data_dir_display,
        llm_provider=llm["provider"],
        llm_model=llm["model"],
        wechat_agent=wechat,
        desktop_enabled=existing.get("desktopExecutor.enabled", True) is True,
        admin_port=DEFAULT_ADMIN_PORT,
        admin_token_file=DEFAULT_ADMIN_TOKEN_FILE,
    )
    plan.block = block

    generated = {
        "dataDir": data_dir_display,
        "publishMode": DEFAULT_PUBLISH_MODE,
        "wechatAgent.enabled": bool(wechat.get("enabled")),
        "wechatAgent.readerBaseUrl": wechat.get("readerBaseUrl"),
        "wechatAgent.hookBaseUrl": wechat.get("hookBaseUrl"),
        "wechatAgent.account": str(wechat.get("account") or ""),
        "wechatAgent.ownerWxid": str(wechat.get("ownerWxid") or ""),
        "adminServer.port": DEFAULT_ADMIN_PORT,
    }
    if plan.existed:
        plan.changedFields = _changed_fields(existing, generated)
        for name in plan.changedFields:
            old_value = existing.get(name)
            new_value = generated.get(name)
            warnings.append(
                f"现有配置中的 {name} 为 {_display_existing_value(name, old_value)}，"
                f"本次将按检测值写为 {_display_generated_value(name, new_value)}。"
            )
    else:
        plan.changedFields = [name for name, value in generated.items() if value is not None]

    if wechat.get("enabled") and not wechat.get("account"):
        warnings.append(
            "Reader 状态不可读：account/ownerWxid 留空；可等 WeChatAgent/Reader 启动后重新运行自动配置。"
        )
    plan.desktopAccountPath = _forward_slashes(data_dir / "desktop-account.txt")
    plan.desktopAccountValue = str(wechat.get("accountDirectory") or "")
    _desktop_account_plan(plan)

    plan.detected = _build_detected(
        profile_name=profile_name,
        available_profiles=available_profiles,
        plugin_root=_forward_slashes(plugin_root),
        data_dir=data_dir_display,
        data_dir_source=data_dir_source,
        existed=plan.existed,
        llm=llm,
        wechat=wechat,
        admin_port=DEFAULT_ADMIN_PORT,
        admin_token_file=DEFAULT_ADMIN_TOKEN_FILE,
        desktop_account_path=plan.desktopAccountPath,
        desktop_account_action=plan.desktopAccountAction,
    )
    return plan

def _format_plan(summary: dict) -> str:
    lines: list[str] = []
    if summary.get("applied"):
        lines.append("DSH Moments Agent 自动配置（已写入）")
    else:
        lines.append("DSH Moments Agent 自动配置（预览模式，未写入任何文件）")
    lines.append(f"profile: {summary.get('profile') or '（未确定）'}")
    lines.append(f"profile 配置: {summary.get('patchPath') or '（未确定）'}")
    lines.append(f"已有插件条目: {'是' if summary.get('existed') else '否'}")
    detected = summary.get("detected") or {}
    if detected.get("dataDir"):
        lines.append(f"dataDir: {detected.get('dataDir')}（来源：{detected.get('dataDirSource')}）")
    if detected.get("pluginRoot"):
        lines.append(f"插件目录: {detected.get('pluginRoot')}")
    llm = detected.get("llm") or {}
    if llm:
        lines.append(f"LLM: {llm.get('provider')} / {llm.get('model')}（来源：{llm.get('source')}）")
    wechat = detected.get("wechatAgent")
    if isinstance(wechat, dict):
        lines.append(f"Reader: {wechat.get('readerBaseUrl') or '（未检测到）'}")
        lines.append(f"Hook: {wechat.get('hookBaseUrl') or '（默认值）'}")
        account = wechat.get("account") or "（未读取到）"
        lines.append(f"账号: {account}（已掩码）")
    else:
        lines.append("WeChatAgent: 未检测到（将写入保守配置）")
    if summary.get("changedFields"):
        lines.append("变更字段: " + "、".join(summary["changedFields"]))
    if summary.get("warnings"):
        lines.append("警告:")
        lines.extend(f" - {item}" for item in summary["warnings"])
    if summary.get("errors"):
        lines.append("错误:")
        lines.extend(f" - {item}" for item in summary["errors"])
    if summary.get("block"):
        lines.append("")
        lines.append("将写入以下配置块（其他条目、注释与 !!js 保持不变）：")
        lines.append(summary["block"].rstrip("\n"))
    lines.append("")
    if summary.get("errors"):
        lines.append("存在前置条件错误：未写入任何文件。")
    elif summary.get("applied"):
        backup = summary.get("backupPath") or "（未备份）"
        lines.append(f"已写入：{summary.get('patchPath')}")
        lines.append(f"已备份：{backup}")
        lines.append("请重启 DSH 插件（或重启 DSH）后生效。")
        if summary.get("desktopAccountAction") in ("created", "unchanged", "keep"):
            lines.append(f"desktop-account.txt: {summary.get('desktopAccountAction')}")
    else:
        lines.append("这是预览：确认无误后加 --apply 才会备份并写入；写入后需重启 DSH 插件。")
    return "\n".join(lines)


def main(argv: list[str] | None = None) -> int:
    """CLI 入口：默认 dry-run；``--apply`` 才写入；``--json`` 输出 JSON。"""
    parser = argparse.ArgumentParser(
        description="DSH Moments Agent 自动配置（默认只预览，不写文件）"
    )
    parser.add_argument("--profile", default=None, help="指定 DSH profile 名称（默认自动选择）")
    parser.add_argument(
        "--apply", action="store_true", help="备份并写入选中 profile 的 cordis.patch.yml"
    )
    parser.add_argument("--json", action="store_true", help="输出 JSON（供客户端/脚本使用）")
    args = parser.parse_args(list(sys.argv[1:] if argv is None else argv))

    plan = build_plan(PROJECT_ROOT, profile=args.profile)
    exit_code = 2 if plan.errors else 0
    if args.apply and not plan.errors:
        try:
            plan = apply_plan(plan)
        except AutoConfigError as exc:
            plan.errors.append(exc.user_message())
            exit_code = 2
    summary = public_summary(plan)
    if args.json:
        print(json.dumps(summary, ensure_ascii=False, indent=2))
    else:
        print(_format_plan(summary))
    return exit_code


if __name__ == "__main__":
    raise SystemExit(main())
