from __future__ import annotations

import json
from datetime import datetime, timedelta
from pathlib import Path
from types import SimpleNamespace

from client.auto_configure import build_plan


PROJECT_ROOT = Path(__file__).resolve().parents[2]
NOW = datetime(2026, 10, 25, 18, 30, 0)
LATER = NOW + timedelta(hours=1)

READER_TOKEN = "TEST_READER_TOKEN_do_not_leak"
HOOK_TOKEN = "TEST_HOOK_TOKEN_do_not_leak"
OWN_WXID = "wxid_owner1234567890"
ACCOUNT_DIR = "wxid_account1234567890_abcd"
OLD_ACCOUNT = "wxid_oldaccount1234567890"
OTHER_ENTRY = "# 其他插件注释\n- id: other\n  name: other\n  config:\n    enabled: true\n"


def fwd(path) -> str:
    return str(Path(path).resolve()).replace("\\", "/")


def make_plugin_root(root, name: str = "dsh-moments-agent") -> Path:
    plugin = Path(root) / "plugins" / name
    plugin.mkdir(parents=True, exist_ok=True)
    (plugin / "package.json").write_text(
        json.dumps({"name": "dsh-moments-agent", "version": "1.0.0"}), encoding="utf-8"
    )
    return plugin


def make_profile(
    home,
    name: str = "desktop",
    *,
    plugin_root=None,
    register: bool = True,
    patch_text: str | None = None,
) -> Path:
    profile = Path(home) / ".dsh" / "profiles" / name
    profile.mkdir(parents=True, exist_ok=True)
    dependencies: dict = {}
    package: dict = {"name": f"dsh-profile-{name}", "private": True, "dependencies": dependencies}
    if plugin_root is not None:
        dependencies["dsh-moments-agent"] = "link:" + str(plugin_root)
    elif register:
        dependencies["dsh-moments-agent"] = "0.1.0"
    if register:
        package["dsh"] = {"profile": {"bundles": ["@deepseek-ai/dsh-base", "dsh-moments-agent"]}}
    (profile / "package.json").write_text(json.dumps(package), encoding="utf-8")
    if patch_text is None:
        patch_text = "# test profile\n" + OTHER_ENTRY
    (profile / "cordis.patch.yml").write_text(patch_text, encoding="utf-8", newline="")
    return profile


def make_wechat_agent(
    root,
    *,
    reader_url="http://127.0.0.1:5031",
    token=READER_TOKEN,
    hook_base_url="http://127.0.0.1:30001",
    provider="deepseek-account",
    model="deepseek-flash",
    ports=None,
    hook_token: bool = True,
):
    root = Path(root)
    app_dir = root / "wechat" / "app"
    app_dir.mkdir(parents=True, exist_ok=True)
    exe = app_dir / "WeChatAgent.exe"
    exe.touch()
    data = root / "wechat" / "data"
    state = data / "workspace" / "state"
    state.mkdir(parents=True, exist_ok=True)
    io_config: dict = {}
    if reader_url is not None:
        io_config["reader_base_url"] = reader_url
    if token is not None:
        io_config["reader_token"] = token
    (state / "wechat-io-config.json").write_text(json.dumps(io_config), encoding="utf-8")
    config_dir = data / "workspace" / "config"
    config_dir.mkdir(parents=True, exist_ok=True)
    agent_config: dict = {}
    if hook_base_url is not None:
        agent_config["hook"] = {"baseUrl": hook_base_url}
    if provider is not None or model is not None:
        agent_config["dsh"] = {"provider": provider, "model": model}
    if ports is not None:
        agent_config["ports"] = ports
    (config_dir / "wechatagent.json").write_text(json.dumps(agent_config), encoding="utf-8")
    if hook_token:
        hook_dir = state / "hook"
        hook_dir.mkdir(parents=True, exist_ok=True)
        (hook_dir / "native-token.txt").write_text(HOOK_TOKEN, encoding="utf-8")
    return exe, data


def agent_processes(*exes):
    return [SimpleNamespace(name="WeChatAgent.exe", exe_path=str(exe)) for exe in exes]


def reader_reply(payload=None, *, calls=None, exc=None):
    body = payload if payload is not None else {"ownWxid": OWN_WXID, "accountDirectory": ACCOUNT_DIR}

    def fetch(url, headers, timeout):
        if calls is not None:
            calls.append({"url": url, "headers": dict(headers), "timeout": timeout})
        if exc is not None:
            raise exc
        return body

    return fetch


def run_build(root, home, *, profile=None, processes=(), fetch=None, now=NOW, project_root=None):
    return build_plan(
        project_root if project_root is not None else Path(root) / "project",
        profile=profile,
        user_home=home,
        environment={},
        processes=list(processes),
        fetch=fetch,
        now=now,
    )
