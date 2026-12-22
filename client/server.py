"""DSH Moments Agent Web 客户端本地服务。

职责：
1. 提供 client/web 下的静态前端（现代 SPA）；
2. 把浏览器请求 /proxy/api/* 代理到本机插件管理 API（127.0.0.1:18766）；
3. 管理令牌只在服务端读取并注入请求头，浏览器永远拿不到 token；
4. 监听 127.0.0.1，由 DSH 主面板承载，显式 --open-browser 可单独打开；
5. 前端心跳停止（浏览器关闭）后自动退出，避免遗留后台进程。

运行：
    python client/server.py --port 18770
    python client/server.py --port 18770 --no-browser
"""

from __future__ import annotations

import sys
from pathlib import Path

if __package__ in (None, ""):
    sys.path.insert(0, str(Path(__file__).resolve().parent.parent))

import argparse
import contextlib
import ctypes
import os
import re
import subprocess
import threading
import time
import webbrowser

from client.executor import EmbeddedExecutor, build_executor_config, executor_input_mode
from client.version import VERSION
from client.webhost import first_run, settings
from client.webhost.first_run import (
    AutoConfigureUnavailable,
    FIRST_RUN_CACHE_TTL_SECONDS,
    FIRST_RUN_PATH,
    FIRST_RUN_WAIT_SECONDS,
    FirstRunDetectionCache,
    auto_configure_error_message,
    first_run_payload,
    load_auto_configure,
    start_first_run_detection,
)
from client.webhost.routes import Handler
from client.webhost.settings import (
    CLIENT_ROOT,
    CONFIG_PATH,
    DEFAULT_ADMIN_URL,
    DEFAULT_DATA_DIR,
    DEFAULT_TOKEN_FILE,
    FROZEN,
    PROJECT_ROOT,
    PUBLISH_MODES,
    RESOURCE_ROOT,
    SETUP_STATE_PATH,
    WEB_ROOT,
    _is_loopback_url,
    apply_executor_mode,
    change_publish_mode,
    detected_data_dir,
    first_run_status,
    load_input_mode,
    load_settings,
    load_setup_state,
    plugin_mode_request,
    redact_home_path,
    save_settings,
    save_setup_state,
    startup_settings,
    write_client_config_for_plan,
)
from client.webhost.setup_routes import AUTO_CONFIGURE_FIELDS, AUTO_CONFIGURE_PATH
from client.webhost.state import ClientServer, ClientState
from client.webhost.transport import MAX_BODY


def launch_browser(url: str) -> None:
    candidates = [
        Path(r"C:\Program Files (x86)\Microsoft\Edge\Application\msedge.exe"),
        Path(r"C:\Program Files\Microsoft\Edge\Application\msedge.exe"),
        Path(r"C:\Program Files\Google\Chrome\Application\chrome.exe"),
        Path(r"C:\Program Files (x86)\Google\Chrome\Application\chrome.exe"),
    ]
    for browser in candidates:
        if browser.is_file():
            try:
                subprocess.Popen(
                    [str(browser), f"--app={url}", "--window-size=1440,920", "--disable-features=Translate"],
                    stdout=subprocess.DEVNULL,
                    stderr=subprocess.DEVNULL,
                )
                return
            except OSError:
                continue
    webbrowser.open(url)


def browser_url(port: int, first_run: bool) -> str:
    """浏览器启动 URL；首次启动带 ``?firstrun=1`` 标记（hash 路由不受影响）。"""
    base = f"http://127.0.0.1:{port}/"
    return base + "?firstrun=1" if first_run else base


def watchdog(state: ClientState, server: ClientServer, idle_seconds: int = 60) -> None:
    while not state.stopping.wait(2):
        with state.lock:
            seen = state.ping_seen
            last = state.last_ping
        if seen and time.time() - last > idle_seconds:
            print("[client] 浏览器心跳停止，客户端自动退出", flush=True)
            state.stopping.set()
            server.shutdown()
            return


def is_admin() -> bool:
    return os.name == "nt" and bool(ctypes.windll.shell32.IsUserAnAdmin())


def elevate_client(argv: list[str]) -> int:
    """Windows 无法原地提升现有进程；只重新启动整个客户端，不创建独立执行器。"""
    shell_execute = ctypes.windll.shell32.ShellExecuteW
    shell_execute.argtypes = [ctypes.c_void_p, ctypes.c_wchar_p, ctypes.c_wchar_p,
                              ctypes.c_wchar_p, ctypes.c_wchar_p, ctypes.c_int]
    shell_execute.restype = ctypes.c_void_p
    result = shell_execute(
        None, "runas", sys.executable,
        subprocess.list2cmdline(argv if FROZEN else ["-X", "utf8", str(Path(__file__).resolve()), *argv]),
        str(PROJECT_ROOT), 0,
    )
    if not result or result <= 32:
        print("管理员启动失败或 UAC 被取消；客户端与执行器均未启动。", file=sys.stderr)
        return 1
    print("[client] 已将启动交给管理员客户端；执行器将在该进程内运行。", flush=True)
    return 0


def run_server(host: str, port: int, admin_url: str, token_file: str, data_dir: str, open_browser: bool,
               *, executor_config=None, panel_origin=None, panel_id=None) -> int:
    if host not in ("127.0.0.1", "localhost"):
        print("拒绝：客户端只允许监听 127.0.0.1", file=sys.stderr)
        return 2
    if not _is_loopback_url(admin_url):
        print("拒绝：管理 API 只允许 http 回环地址", file=sys.stderr)
        return 2
    if not WEB_ROOT.is_dir():
        print(f"拒绝：前端目录不存在 {WEB_ROOT}", file=sys.stderr)
        return 2
    # 内置 geometry 执行器使用物理像素坐标：客户端进程也必须先完成 DPI 感知。
    try:
        from desktop.window_locator import ensure_dpi_aware
        print(f"[client] 进程 DPI 感知：{ensure_dpi_aware()}", flush=True)
    except Exception as exc:  # 非 Windows 或导入失败时保持默认行为
        print(f"[client] DPI 感知初始化失败：{exc}", flush=True)
    if port not in (0,):
        for candidate_port in range(port, min(port + (1 if panel_id else 10), 65536)):
            try:
                server = ClientServer((host, candidate_port), Handler)
                port = candidate_port
                break
            except OSError as exc:
                print(f"[client] 端口 {candidate_port} 不可用（{exc}），尝试下一个", flush=True)
        else:
            print("拒绝：找不到可用端口", file=sys.stderr)
            return 3
    else:
        server = ClientServer((host, 0), Handler)
        port = server.server_address[1]
    state = ClientState(admin_url, token_file, data_dir, server)
    server.panel_origin, server.panel_id = panel_origin, panel_id
    if panel_id:
        state.touch()
    Handler.state = state
    executor = None
    if executor_config is not None:
        try:
            executor = EmbeddedExecutor(executor_config)
            state.executor = executor
            try:
                selected = plugin_mode_request(state)
                apply_executor_mode(executor, selected["mode"])
            except Exception:
                apply_executor_mode(executor, "PREPARE_ONLY")
                print("[client] 无法同步插件发表模式，执行器保持仅准备；请重载 DSH 插件后在设置中选择模式。", flush=True)
        except Exception as exc:
            server.server_close()
            print(f"桌面执行器启动失败：{exc}", file=sys.stderr)
            return 4
    first_run = first_run_status()
    url = browser_url(port, first_run["firstRun"])
    print(f"[client] DSH Moments Agent 客户端已启动：{url}", flush=True)
    print(f"[client] 管理 API：{admin_url}；令牌文件：{token_file}", flush=True)
    try:
        if executor is not None:
            print(f"[client] 桌面执行器已在同一进程启动：127.0.0.1:{executor.server.server_port} PID={os.getpid()}", flush=True)
        if first_run["firstRun"]:
            print("[client] 检测到首次启动：前端会显示自动配置引导（只读检测；写入需二次确认）。", flush=True)
            if open_browser:
                # 只有确实要打开浏览器时才预触发检测；--no-browser/测试进程不做无谓探测。
                start_first_run_detection()
        if open_browser:
            launch_browser(url)
        threading.Thread(target=watchdog, args=(state, server), daemon=True).start()
        server.serve_forever(poll_interval=0.5)
    except KeyboardInterrupt:
        pass
    finally:
        state.stopping.set()
        server.server_close()
        if executor is not None:
            executor.close()
        print("[client] 已退出", flush=True)
    return 0


def main(argv: list[str] | None = None) -> int:
    if os.name == "nt" and not FROZEN:
        try:
            dpi = ctypes.WinDLL("user32", use_last_error=True).SetProcessDpiAwarenessContext
            dpi.argtypes, dpi.restype = [ctypes.c_void_p], ctypes.c_bool
            dpi(ctypes.c_void_p(-4))
        except (AttributeError, OSError):
            pass
    settings = startup_settings()
    parser = argparse.ArgumentParser(description="DSH Moments Agent Web 客户端")
    parser.add_argument("--host", default="127.0.0.1")
    parser.add_argument("--port", type=int, default=18770)
    parser.add_argument("--admin-url", default=settings["baseUrl"])
    parser.add_argument("--token-file", default=settings["tokenFile"])
    parser.add_argument("--data-dir", default=settings["dataDir"])
    browser = parser.add_mutually_exclusive_group()
    browser.add_argument("--no-browser", dest="open_browser", action="store_false")
    browser.add_argument("--open-browser", dest="open_browser", action="store_true", help="单独打开浏览器页面")
    parser.set_defaults(open_browser=False)
    parser.add_argument("--panel-id", help=argparse.SUPPRESS)
    parser.add_argument("--panel-origin", help=argparse.SUPPRESS)
    parser.add_argument("--client-only", action="store_true", help="仅运行 Web 代理（诊断用，不启用执行器）")
    input_group = parser.add_mutually_exclusive_group()
    input_group.add_argument("--background-input", dest="input_mode", action="store_const", const="background", help="实验性窗口消息输入，不切换前台、不移动鼠标")
    input_group.add_argument("--quiet-background", dest="input_mode", action="store_const", const="quiet", help="实验性隐身窗口接力与后台输入")
    parser.add_argument("--executor-port", type=int, default=18765)
    parser.add_argument("--expected-account", default=None)
    parser.add_argument("--trusted-account-source", choices=("local", "wechatagent"), default="local",
                        help="默认通过当前微信进程核验账号；已有 Reader 部署可显式选择 wechatagent")
    parser.add_argument("--client-version", default="4.1.10.27")
    parser.add_argument("--allow-publish", action="store_true")
    parser.add_argument("--version", action="version", version=f"dsh-moments-client {VERSION}")
    argv = list(sys.argv[1:] if argv is None else argv)
    args = parser.parse_args(argv)
    if args.panel_id or args.panel_origin:
        if not (re.fullmatch(r"[a-f0-9-]{36}", args.panel_id or "") and
                (args.panel_origin == "dsh-app://app" or
                 re.fullmatch(r"http://(?:localhost|127\.0\.0\.1):[0-9]{1,5}", args.panel_origin or ""))):
            parser.error("DSH 面板仅接受本机 HTTP 来源")
    active_input = args.input_mode or load_input_mode(panel=bool(args.panel_id))
    args.background_input = active_input == "background"
    args.quiet_background = active_input == "quiet"
    executor_config = None
    if not args.client_only:
        try:
            executor_config = build_executor_config(args)
        except (ValueError, OSError) as exc:
            print(f"执行器配置错误：{exc}", file=sys.stderr)
            return 2
        if os.name == "nt" and not is_admin():
            return elevate_client(argv)
    # UAC 启动的服务不另开控制台，启动错误仍落盘供排查。
    with contextlib.ExitStack() as stack:
        if os.name == "nt" and not args.client_only:
            log_path = Path(args.data_dir) / "client-web.log"
            log_path.parent.mkdir(parents=True, exist_ok=True)
            log = stack.enter_context(log_path.open("a", encoding="utf-8", buffering=1))
            stack.enter_context(contextlib.redirect_stdout(log))
            stack.enter_context(contextlib.redirect_stderr(log))
        return run_server(
            args.host, args.port, args.admin_url.rstrip("/"),
            args.token_file, args.data_dir, args.open_browser and not args.panel_id,
            executor_config=executor_config,
            **({"panel_origin": args.panel_origin, "panel_id": args.panel_id} if args.panel_id else {}),
        )


if __name__ == "__main__":
    raise SystemExit(main())
