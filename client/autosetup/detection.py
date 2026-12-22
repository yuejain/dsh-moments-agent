"""Discover registered DSH profiles, the reader and model settings."""

from __future__ import annotations

import json
import urllib.request
from pathlib import Path

from client.autosetup.model import (
    DEFAULT_HOOK_BASE_URL,
    DEFAULT_LLM_MODEL,
    DEFAULT_LLM_PROVIDER,
    MAX_JSON_BYTES,
    MAX_TEXT_FIELD,
    PLUGIN_ID,
    READER_STATUS_PATH,
    READER_TIMEOUT_SECONDS,
)
from client.autosetup.patch import read_entry_literals
from client.discovery import local_url, read_object


class _NoRedirect(urllib.request.HTTPRedirectHandler):
    """Reader 请求禁止重定向：避免回环服务把 Bearer 令牌带到其他地址。"""

    def redirect_request(self, *args, **kwargs):  # noqa: D401 - urllib 接口
        return None


def _default_fetch(url: str, headers: dict, timeout: float):
    """默认 Reader 状态探测：GET 回环地址，响应解析为 JSON 对象。

    异常信息只保留 HTTP 状态 / 类型，不读取响应正文（正文可能含账号信息）。
    """
    effective_timeout = min(float(timeout), READER_TIMEOUT_SECONDS)
    request = urllib.request.Request(url, headers=headers, method="GET")
    opener = urllib.request.build_opener(_NoRedirect)
    with opener.open(request, timeout=effective_timeout) as response:
        status = getattr(response, "status", 200)
        if status < 200 or status >= 300:
            raise OSError(f"HTTP {status}")
        raw = response.read(MAX_JSON_BYTES + 1)
    if len(raw) > MAX_JSON_BYTES:
        raise ValueError("响应过大")
    payload = json.loads(raw.decode("utf-8-sig") or "{}")
    if not isinstance(payload, dict):
        raise ValueError("响应不是 JSON 对象")
    return payload

def _forward_slashes(path) -> str:
    return str(path).replace("\\", "/")


def _safe_text(value, max_length: int = MAX_TEXT_FIELD) -> str:
    if not isinstance(value, str):
        return ""
    value = value.strip()
    if not value or len(value) > max_length:
        return ""
    return value


def _first_text(mapping: dict, *keys: str) -> str:
    for key in keys:
        value = _safe_text(mapping.get(key))
        if value:
            return value
    return ""


def _profile_is_registered(profile_dir: Path) -> bool:
    package = read_object(profile_dir / "package.json")
    dependencies = package.get("dependencies")
    if isinstance(dependencies, dict) and PLUGIN_ID in dependencies:
        return True
    dsh = package.get("dsh")
    profile = dsh.get("profile") if isinstance(dsh, dict) else None
    bundles = profile.get("bundles") if isinstance(profile, dict) else None
    return isinstance(bundles, list) and PLUGIN_ID in bundles


def _profile_dependency(profile_dir: Path) -> object:
    package = read_object(profile_dir / "package.json")
    dependencies = package.get("dependencies")
    return dependencies.get(PLUGIN_ID) if isinstance(dependencies, dict) else None


def _resolve_plugin_root(profile_dir: Path, project_root: Path, warnings: list[str]):
    """推导插件安装根目录：profile 依赖 link: > node_modules > 传入的项目根。"""
    dependency = _profile_dependency(profile_dir)
    if isinstance(dependency, str) and dependency.strip().lower().startswith("link:"):
        raw_path = dependency.strip()[len("link:") :].strip()
        if raw_path:
            candidate = Path(raw_path).expanduser()
            if not candidate.is_absolute():
                candidate = profile_dir / candidate
            try:
                candidate = candidate.resolve()
            except OSError:
                candidate = None
            if candidate is not None and candidate.is_dir():
                return candidate, "profile-package.json-link"
            warnings.append(
                f"profile 依赖中的 {PLUGIN_ID} 链接路径不存在（{raw_path}），继续尝试其他位置。"
            )
    plugin_dir = profile_dir / "node_modules" / PLUGIN_ID
    if plugin_dir.is_dir():
        package = read_object(plugin_dir / "package.json")
        if package.get("name") == PLUGIN_ID:
            try:
                return plugin_dir.resolve(), "profile-node_modules"
            except OSError:
                pass
    root = project_root
    warnings.append(
        "未在 profile 中找到插件注册路径，dataDir 回退为传入的项目目录 data"
        "（可能不正确，请在写入前确认）。"
    )
    return root, "project-root-fallback"


def _select_profile(
    profiles: list[dict], requested: str | None, warnings: list[str]
) -> tuple[dict | None, str | None]:
    by_name: dict[str, dict] = {}
    for item in profiles:
        if isinstance(item, dict) and isinstance(item.get("name"), str):
            by_name[item["name"]] = item
    if requested:
        selected = by_name.get(requested)
        if selected is None:
            return None, f"DSH profile 不存在：{requested}"
        return selected, None
    if not by_name:
        return None, "未找到 DSH profile（~/.dsh/profiles 为空）；请先安装并启动 DSH"
    names = sorted(by_name)
    registered = []
    for name in names:
        path_text = by_name[name].get("path")
        if isinstance(path_text, str) and path_text:
            if _profile_is_registered(Path(path_text)):
                registered.append(by_name[name])
    if len(registered) == 1:
        return registered[0], None
    if len(registered) > 1:
        names_text = "、".join(str(item.get("name")) for item in registered)
        return None, f"检测到多个已注册 {PLUGIN_ID} 的 profile（{names_text}），请使用 --profile 指定"
    if "desktop" in by_name:
        warnings.append("未检测到已注册 dsh-moments-agent 的 profile，默认使用 desktop profile。")
        return by_name["desktop"], None
    if len(names) == 1:
        warnings.append(f"未检测到已注册 dsh-moments-agent 的 profile，使用唯一的 profile：{names[0]}。")
        return by_name[names[0]], None
    return None, f"检测到多个 profile（{'、'.join(names)}）但都未注册 {PLUGIN_ID}，请使用 --profile 指定"


def _probe_reader_status(
    base_url: str, token: str, fetch, warnings: list[str]
) -> dict:
    """只读探测 Reader 状态，返回 ownWxid/accountDirectory；失败只 warning。"""
    url = base_url.rstrip("/") + READER_STATUS_PATH
    headers = {"Authorization": f"Bearer {token}", "Accept": "application/json"}
    fetch = fetch or _default_fetch
    try:
        payload = fetch(url, headers, READER_TIMEOUT_SECONDS)
    except Exception as exc:  # 不拼接异常原文：自定义 fetch 的异常可能含敏感信息
        warnings.append(
            f"Reader 状态探测失败（{type(exc).__name__}）：account/ownerWxid 留空，不影响写入。"
        )
        return {}
    finally:
        headers.clear()
        token = ""  # noqa: F841 - 令牌不保留在计划里
    if not isinstance(payload, dict):
        warnings.append("Reader 状态响应不是 JSON 对象：account/ownerWxid 留空。")
        return {}
    if payload.get("ok") is False:
        warnings.append("Reader 状态接口返回未就绪：account/ownerWxid 留空。")
        return {}
    data = payload.get("data") if isinstance(payload.get("data"), dict) else payload
    own_wxid = _first_text(data, "ownWxid", "own_wxid")
    account_directory = _first_text(data, "accountDirectory", "account_directory")
    if not own_wxid and not account_directory:
        warnings.append("Reader 状态未返回 ownWxid/accountDirectory：账号信息留空。")
        return {}
    return {"ownWxid": own_wxid, "accountDirectory": account_directory}


def _detect_wechat_agent(discovered: dict, fetch, warnings: list[str]) -> dict:
    """从 discovery 结果读取 WeChatAgent 配置；任何失败都降级，不中断。"""
    result = {
        "found": False,
        "enabled": False,
        "dataDir": None,
        "readerConfigPath": None,
        "readerBaseUrl": None,
        "hookBaseUrl": DEFAULT_HOOK_BASE_URL,
        "hookTokenFile": None,
        "account": "",
        "ownerWxid": "",
        "accountDirectory": "",
        "readerStatus": "not-configured",
        "llmProvider": "",
        "llmModel": "",
        "ports": {},
    }
    connections = discovered.get("wechatConnections")
    if not isinstance(connections, list) or not connections:
        warnings.append(
            "未检测到 WeChatAgent 数据目录：wechatAgent 保持关闭，Hook 地址使用默认值 "
            f"{DEFAULT_HOOK_BASE_URL}；可稍后在 DSH 中手工填写。"
        )
        return result
    if len(connections) > 1:
        warnings.append(f"检测到 {len(connections)} 个 WeChatAgent 数据目录，仅使用第一个。")
    connection = connections[0] if isinstance(connections[0], dict) else {}
    data_dir_text = _safe_text(connection.get("dataDir"), 1024)
    if not data_dir_text:
        warnings.append("WeChatAgent 数据目录信息不完整：wechatAgent 保持关闭。")
        return result
    data_dir = Path(data_dir_text)
    result["found"] = True
    result["dataDir"] = _forward_slashes(data_dir)

    # ---- wechatagent.json：Hook 地址 / dsh provider,model ----
    agent_config = read_object(data_dir / "workspace" / "config" / "wechatagent.json")
    if not agent_config:
        warnings.append(
            "未找到或无法解析 wechatagent.json：Hook 地址使用默认值，模型使用 profile 中的 "
            "agent-default-model 或默认值。"
        )
    else:
        hook = agent_config.get("hook")
        hook_raw = hook.get("baseUrl") if isinstance(hook, dict) else None
        hook_url = local_url(hook_raw) if hook_raw else None
        if hook_url:
            result["hookBaseUrl"] = hook_url
        elif hook_raw:
            warnings.append("wechatagent.json 中 hook.baseUrl 无效或不是本机回环地址，已回退默认值。")
        dsh = agent_config.get("dsh")
        if isinstance(dsh, dict):
            result["llmProvider"] = _safe_text(dsh.get("provider"), 120)
            result["llmModel"] = _safe_text(dsh.get("model"), 120)
        ports = agent_config.get("ports")
        if isinstance(ports, dict):
            safe_ports = {}
            for name in ("weflow", "onebot", "adapter", "dshPlugin"):
                value = ports.get(name)
                if isinstance(value, int) and 1 <= value <= 65535:
                    safe_ports[name] = value
            result["ports"] = safe_ports

    hook_token_path = data_dir / "workspace" / "state" / "hook" / "native-token.txt"
    try:
        if hook_token_path.is_file():
            result["hookTokenFile"] = _forward_slashes(hook_token_path.resolve())
    except OSError:
        pass

    # ---- wechat-io-config.json：Reader 地址 / 令牌（正文只用于一次探测）----
    reader_path_text = _safe_text(connection.get("readerConfigPath"), 1024)
    if not reader_path_text:
        warnings.append("未找到 wechat-io-config.json：wechatAgent 保持关闭。")
        return result
    reader_path = Path(reader_path_text)
    reader_config = read_object(reader_path)
    if not reader_config:
        warnings.append("wechat-io-config.json 无法读取或为空：wechatAgent 保持关闭。")
        return result
    raw_base_url = reader_config.get("reader_base_url")
    reader_base_url = local_url(raw_base_url) if raw_base_url else None
    if not reader_base_url:
        if raw_base_url in (None, ""):
            warnings.append("wechat-io-config.json 缺少 reader_base_url：wechatAgent 保持关闭。")
        else:
            warnings.append(
                "wechat-io-config.json 的 reader_base_url 不是本机回环地址，已拒绝该字段："
                "wechatAgent 保持关闭。"
            )
        return result

    result["enabled"] = True
    result["readerConfigPath"] = _forward_slashes(reader_path.resolve())
    result["readerBaseUrl"] = reader_base_url
    result["readerStatus"] = "configured"

    token = _safe_text(reader_config.get("reader_token"), 4096)
    if not token:
        warnings.append(
            "wechat-io-config.json 未提供 Reader 令牌：跳过账号探测，account/ownerWxid 留空。"
        )
        return result
    status = _probe_reader_status(reader_base_url, token, fetch, warnings)
    token = ""  # noqa: F841 - 令牌正文不保留在计划/摘要里
    if status:
        # 与插件 adapter 的校验语义保持一致：account 存 Reader 的 accountDirectory
        # （微信数据目录名 / 账号 id），ownerWxid 存 ownWxid（审批人 wxid）。
        own_wxid = _safe_text(status.get("ownWxid"), MAX_TEXT_FIELD)
        account_directory = _safe_text(status.get("accountDirectory"), MAX_TEXT_FIELD)
        result["readerStatus"] = "ok"
        result["account"] = account_directory or own_wxid
        result["ownerWxid"] = own_wxid
        result["accountDirectory"] = account_directory
    elif result["readerStatus"] == "configured":
        result["readerStatus"] = "unavailable"
    return result


def _detect_llm(wechat: dict, patch_text: str | None, warnings: list[str]) -> dict:
    """provider/model 优先级：wechatagent.json → profile agent-default-model → 默认。"""
    profile_provider = profile_model = ""
    if patch_text:
        settings = read_entry_literals(patch_text, "agent-default-model")
        profile_provider = _safe_text(settings.get("provider"), 120)
        profile_model = _safe_text(settings.get("model"), 120)

    def pick(detected: str, profile_value: str, fallback: str, label: str) -> tuple[str, str]:
        if detected:
            return detected, "wechatagent"
        if profile_value:
            return profile_value, "profile-agent-default-model"
        warnings.append(f"未检测到 {label}，使用默认值。")
        return fallback, "default"

    provider, provider_source = pick(
        _safe_text(wechat.get("llmProvider"), 120),
        profile_provider,
        DEFAULT_LLM_PROVIDER,
        "LLM provider",
    )
    model, model_source = pick(
        _safe_text(wechat.get("llmModel"), 120),
        profile_model,
        DEFAULT_LLM_MODEL,
        "LLM model",
    )
    source = provider_source if provider_source == model_source else "mixed"
    return {"provider": provider, "model": model, "source": source}
