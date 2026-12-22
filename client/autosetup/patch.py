"""Read and merge the plugin entry without evaluating arbitrary YAML."""

from __future__ import annotations

import json
import re

from client.autosetup.model import (
    AutoConfigError,
    DEFAULT_ADMIN_PORT,
    DEFAULT_ADMIN_TOKEN_FILE,
    DEFAULT_DESKTOP_EXECUTOR_BASE_URL,
    DEFAULT_HOOK_BASE_URL,
    DEFAULT_OWNER_CHANNEL,
    DEFAULT_PUBLISH_MODE,
    PLUGIN_ID,
    _ENTRY_ID_TEMPLATE,
    _LITERAL_LINE_RE,
)


def _entry_indexes(lines: list[str], entry_id: str = PLUGIN_ID) -> list[int]:
    pattern = re.compile(_ENTRY_ID_TEMPLATE.format(entry_id=re.escape(entry_id)))
    return [index for index, line in enumerate(lines) if pattern.match(line)]


def _entry_end(lines: list[str], start: int) -> int:
    """条目边界 = 下一条顶层 ``- `` 或 EOF。"""
    end = start + 1
    while end < len(lines) and not lines[end].startswith("- "):
        end += 1
    return end


def _structure_error(lines: list[str]) -> str | None:
    """确认文件是「顶层 YAML 数组」；识别不了就拒绝自动写入。"""
    content_seen = False
    for index, line in enumerate(lines, start=1):
        stripped = line.strip()
        if not stripped or stripped.startswith("#"):
            continue
        if line.startswith("- "):
            content_seen = True
            continue
        if line.startswith((" ", "\t")):
            if not content_seen:
                return f"第 {index} 行不是顶层数组条目"
            continue
        if stripped == "---" or stripped.startswith("--- "):
            continue
        return f"第 {index} 行不是顶层数组条目"
    return None


def _looks_like_special(raw: str) -> bool:
    return raw.startswith(("!", "|", ">", "&", "*", "{", "["))


def _literal_value(raw: str):
    """把受限 YAML 标量读成 str/bool/int；求值语义（!!js 等）一律返回 None。"""
    raw = raw.strip()
    if not raw:
        return None
    if raw.startswith('"'):
        try:
            value = json.loads(raw)
        except ValueError:
            return None
        return value if isinstance(value, str) else None
    if raw.startswith("'"):
        if len(raw) >= 2 and raw.endswith("'"):
            return raw[1:-1].replace("''", "'")
        return None
    raw = raw.split(" #", 1)[0].strip()
    if not raw or _looks_like_special(raw):
        return None
    lowered = raw.casefold()
    if lowered in ("null", "~"):
        return None
    if lowered == "true":
        return True
    if lowered == "false":
        return False
    if re.fullmatch(r"-?[0-9]+", raw):
        return int(raw)
    return raw


def read_entry_literals(text: str, entry_id: str = PLUGIN_ID) -> dict:
    """读取某个顶层条目内白名单风格的简单标量（不执行 YAML 求值）。

    只识别 4 空格缩进的 config 键与 6 空格缩进的二级键；
    返回 ``{"dataDir": ..., "wechatAgent.enabled": ...}`` 这类扁平键。
    文件里有重复条目或结构不可读时返回 ``{}``（调用方跳过对比，不报错）。
    """
    lines = text.splitlines()
    entries = _entry_indexes(lines, entry_id)
    if len(entries) != 1:
        return {}
    start = entries[0]
    end = _entry_end(lines, start)
    section = None
    output: dict = {}
    for line in lines[start + 1 : end]:
        match = _LITERAL_LINE_RE.match(line)
        if not match:
            continue
        indent = len(match.group(1))
        key = match.group(2)
        raw = match.group(3)
        has_value = bool(raw.strip()) and not raw.strip().startswith("#")
        if indent == 4:
            if has_value:
                section = None
                value = _literal_value(raw)
                if value is not None:
                    output[key] = value
            else:
                section = key
        elif indent == 6 and section:
            value = _literal_value(raw)
            if value is not None:
                output[f"{section}.{key}"] = value
    return output


def _yaml_scalar(value: str) -> str:
    """渲染一个 YAML 标量：安全字符直接写，含空格/特殊字符用单引号转义。"""
    if value == "":
        return "''"
    if re.fullmatch(r"[A-Za-z0-9_./\\:@+=-]+", value) and not re.fullmatch(
        r"[-+]?(?:[0-9]+(?:\.[0-9]*)?|\.[0-9]+)", value
    ):
        return value
    return "'" + value.replace("'", "''") + "'"


def render_block(
    *,
    data_dir: str,
    llm_provider: str,
    llm_model: str,
    wechat_agent: dict,
    desktop_enabled: bool = True,
    admin_port: int = DEFAULT_ADMIN_PORT,
    admin_token_file: str = DEFAULT_ADMIN_TOKEN_FILE,
) -> str:
    """生成插件条目块（含注释；不含任何令牌正文）。"""
    agent = wechat_agent or {}
    enabled = bool(agent.get("enabled"))
    lines = [
        f"- id: {PLUGIN_ID}",
        "  # 由自动配置生成：只包含本机路径与安全默认值，不含任何令牌正文；写入后需重启 DSH 插件生效。",
        f"  name: {PLUGIN_ID}",
        "  config:",
        "    enabled: true",
        f"    dataDir: {_yaml_scalar(data_dir)}",
        f"    publishMode: {DEFAULT_PUBLISH_MODE}",
        "    killSwitch: false",
        "    scheduleEnabled: false",
        f"    ownerChannel: {DEFAULT_OWNER_CHANNEL}",
        "    llm:",
        f"      provider: {_yaml_scalar(llm_provider)}",
        f"      model: {_yaml_scalar(llm_model)}",
        "    wechatAgent:",
        f"      enabled: {'true' if enabled else 'false'}",
    ]
    reader_base_url = agent.get("readerBaseUrl")
    if enabled and reader_base_url:
        lines.append(f"      readerBaseUrl: {_yaml_scalar(str(reader_base_url))}")
    hook_base_url = agent.get("hookBaseUrl") or DEFAULT_HOOK_BASE_URL
    lines.append(f"      hookBaseUrl: {_yaml_scalar(str(hook_base_url))}")
    if enabled and agent.get("readerConfigPath"):
        lines.append(f"      readerConfigPath: {_yaml_scalar(str(agent['readerConfigPath']))}")
    if enabled and agent.get("hookTokenFile"):
        lines.append(f"      hookTokenFile: {_yaml_scalar(str(agent['hookTokenFile']))}")
    lines.append(f"      account: {_yaml_scalar(str(agent.get('account') or ''))}")
    lines.append(f"      ownerWxid: {_yaml_scalar(str(agent.get('ownerWxid') or ''))}")
    lines.extend(
        [
            "    desktopExecutor:",
            f"      enabled: {'true' if desktop_enabled else 'false'}",
            f"      baseUrl: {_yaml_scalar(DEFAULT_DESKTOP_EXECUTOR_BASE_URL)}",
            "    images:",
            "      providers:",
            "        - local-illustration",
            "        - manual-subscription",
            "        - local-import",
            "      officialApiEnabled: false",
            "    policy:",
            "      dailyLimit: 2",
            "      minIntervalMinutes: 180",
            "      quietHours: ['23:00', '08:00']",
            "      requireApproval: true",
            "      approvalTtlMinutes: 120",
            "      minScoreToPublish: 0.62",
            "    adminServer:",
            "      enabled: true",
            f"      port: {int(admin_port)}",
            f"      tokenFile: {_yaml_scalar(admin_token_file)}",
            "    chatMemory:",
            "      enabled: false",
        ]
    )
    return "\n".join(lines) + "\n"


def merge_patch_text(text: str, block: str) -> str:
    """把配置块合并进 patch 文本：已有条目整块替换，没有则追加。

    - 只按行定位 ``^- id: dsh-moments-agent``；条目边界 = 下一条顶层 ``- `` 或 EOF；
    - 其他条目、注释、``!!js`` 原样保留；条目尾部与下一条之间的空行/注释保留；
    - 文件结构不是顶层数组、或条目重复时抛 ``AutoConfigError``（拒绝写入）。
    """
    if not isinstance(text, str) or not isinstance(block, str):
        raise AutoConfigError("配置结构内部错误：patch/block 不是文本")
    block_text = block.replace("\r\n", "\n").replace("\r", "\n")
    block_lines = block_text.rstrip("\n").split("\n")
    if not block_lines or not block_lines[0].strip():
        raise AutoConfigError("生成的配置块为空，已取消写入")

    lines = text.splitlines()
    structure_error = _structure_error(lines)
    if structure_error:
        raise AutoConfigError(
            f"{structure_error}；文件结构无法安全识别，请按 docs/operations/AUTO_SETUP.md 手工配置"
        )
    entries = _entry_indexes(lines)
    if len(entries) > 1:
        raise AutoConfigError(
            f"profile 中存在 {len(entries)} 个 {PLUGIN_ID} 条目，无法确定替换哪一个；请先手工合并"
        )

    crlf = text.count("\r\n")
    lf_only = text.count("\n") - crlf
    newline = "\r\n" if crlf > lf_only else "\n"

    if entries:
        start = entries[0]
        end = _entry_end(lines, start)
        boundary = end
        # 保留条目与下一条之间的空行/注释（属于分隔区，不属于被替换的条目）。
        while end > start + 1 and (
            not lines[end - 1].strip() or lines[end - 1].lstrip().startswith("#")
        ):
            end -= 1
        new_lines = lines[:start] + block_lines + lines[end:boundary] + lines[boundary:]
    else:
        new_lines = list(lines)
        while new_lines and not new_lines[-1].strip():
            new_lines.pop()
        if new_lines:
            new_lines.append("")
        new_lines.extend(block_lines)

    merged = newline.join(new_lines)
    if not merged.endswith("\n"):
        merged += newline
    return merged
