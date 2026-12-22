"""DSH Moments Agent —— Windows 桌面执行器 HTTP 服务。

只监听 127.0.0.1，所有请求必须携带 ``X-Moments-Token``。端点、JSON 字段与
错误码见 ``docs/architecture/desktop-executor-protocol.md``。

安全边界：
- 默认 PREPARE_ONLY 且绝不点击发表；只有同时 ``--allow-publish`` 与
  ``mode 为 APPROVAL_REQUIRED 或 POLICY_AUTONOMOUS`` 时才允许；
- 请求体上限 8 MiB；token 缺失/错误返回 401；未知端点 404；方法错误 405；
- 所有资产路径与截图目录必须位于配置的根目录内，拒绝 ``..``、绝对路径逃逸、
  符号链接/重解析点；
- token 与正文不写入日志；错误响应不回显 token。
"""
from __future__ import annotations

import sys
from pathlib import Path

if __package__ in (None, ""):
    sys.path.insert(0, str(Path(__file__).resolve().parents[1]))
    __package__ = "desktop"

import argparse
import dataclasses
import logging
import os
import signal
from typing import Any
from .config import (
    ConfigError,
    DEFAULT_PORT,
    ExecutorConfig,
    VERSION,
    load_config_file,
    read_token_file,
    validate_token,
    write_token_file,
)
from .executor_app import ExecutorApp, build_driver
from .executor_delete import DeleteEndpoint
from .executor_http import (
    ExecutorHTTPServer,
    ExecutorRequestHandler,
    MAX_REQUEST_LOG_PATH,
    _safe_log_path,
    create_server,
)
from .executor_logging import _LOGGER, configure_logging
from .executor_prepare import MAX_PREPARED_ATTEMPTS, PrepareEndpoint
from .executor_publish import PublishEndpoint
from .wechat_driver import WechatDriver
from .window_locator import ensure_dpi_aware


DEFAULT_TOKEN_FILE = os.path.join("data", "desktop-token.txt")


def build_parser() -> argparse.ArgumentParser:
    parser = argparse.ArgumentParser(
        description="DSH Moments Agent Windows 桌面执行器（仅监听 127.0.0.1）",
    )
    parser.add_argument("--config", default=None, help="扁平执行器 JSON 配置文件路径（可选）")
    parser.add_argument("--host", default=None, help="只允许 127.0.0.1 / localhost")
    parser.add_argument("--port", type=int, default=None, help=f"监听端口，默认 {DEFAULT_PORT}")
    parser.add_argument(
        "--mode",
        choices=("PREPARE_ONLY", "APPROVAL_REQUIRED", "POLICY_AUTONOMOUS"),
        default=None,
        help="PREPARE_ONLY（默认，禁止发表）、APPROVAL_REQUIRED 或 POLICY_AUTONOMOUS",
    )
    parser.add_argument("--background-input", action="store_true", help="实验性后台窗口消息输入")
    parser.add_argument("--quiet-background", action="store_true", help="实验性隐身窗口接力（geometry 后台输入）")
    parser.add_argument("--allow-publish", action="store_true", help="显式允许点击发表（仍需第二或第三档）")
    parser.add_argument(
        "--driver",
        choices=("uia", "geometry"),
        default=None,
        help="驱动类型：uia（默认）或 geometry（微信 4.x 几何/像素，opt-in）",
    )
    parser.add_argument(
        "--geometry-allow-publish",
        action="store_true",
        help="geometry 驱动显式允许点击发表/删除（仍需 --allow-publish + 第二或第三档）",
    )
    parser.add_argument(
        "--geometry-require-admin",
        action="store_true",
        help="强制要求执行器具备管理员权限（默认：仅当微信进程提权时才要求）",
    )
    parser.add_argument(
        "--ocr-python",
        default=None,
        help="OCR 使用的 DSH Python 3.12 路径（默认自动探测）",
    )
    parser.add_argument(
        "--max-publish-click-retries",
        type=int,
        default=None,
        help="geometry 点击发表后的有限重试次数（0-2，默认 1）",
    )
    parser.add_argument(
        "--retry-backoff-seconds",
        type=float,
        default=None,
        help="geometry 重试退避秒数（默认 2）",
    )
    parser.add_argument("--token-file", default=None, help="token 文件；不存在则自动生成")
    parser.add_argument("--screenshot-dir", default=None, help="截图目录")
    parser.add_argument("--asset-root", action="append", default=None, help="允许的素材根目录，可重复")
    parser.add_argument("--log-file", default=None, help="日志文件")
    parser.add_argument(
        "--expected-account",
        default=None,
        help="预期的微信账号；trusted_account_source=wechatagent 时必填",
    )
    parser.add_argument(
        "--trusted-account-source",
        choices=("uia", "local", "wechatagent"),
        default=None,
        help="账号验证来源：uia（界面）、local（当前微信进程占用的账号目录）或 wechatagent（插件验证）",
    )
    parser.add_argument(
        "--assume-client-version",
        default=None,
        help="已人工确认的运行中客户端版本（必须同时出现在 supportedVersions 中）",
    )
    parser.add_argument("--version", action="version", version=f"dsh-moments-desktop {VERSION}")
    return parser


def build_config(args: argparse.Namespace) -> ExecutorConfig:
    """按“默认值 → 配置文件 → CLI 参数”的优先级构建配置。"""
    base = load_config_file(args.config) if args.config else ExecutorConfig()
    overrides: dict[str, Any] = {}
    if args.background_input:
        overrides["geometry_background_input"] = True
    if getattr(args, 'quiet_background', False):
        overrides.update(driver='geometry', geometry_background_input=True,
                         geometry_background_capture=True, geometry_quiet_mode=True)
        if not args.config:
            from desktop.config import QUIET_SUPPORTED_VERSIONS
            overrides["supported_versions"] = QUIET_SUPPORTED_VERSIONS
    if args.host is not None:
        overrides["host"] = args.host.strip()
    if args.port is not None:
        overrides["port"] = args.port
    if args.mode is not None:
        overrides["mode"] = args.mode.upper()
    if args.allow_publish:
        overrides["allow_publish"] = True
    if args.driver is not None:
        overrides["driver"] = args.driver
    if args.geometry_allow_publish:
        overrides["geometry_allow_publish"] = True
    if args.geometry_require_admin:
        overrides["geometry_require_admin"] = True
    if args.ocr_python is not None:
        overrides["ocr_python"] = os.path.abspath(args.ocr_python)
    if args.max_publish_click_retries is not None:
        overrides["max_publish_click_retries"] = args.max_publish_click_retries
    if args.retry_backoff_seconds is not None:
        overrides["retry_backoff_seconds"] = args.retry_backoff_seconds
    if args.token_file is not None:
        overrides["token_file"] = os.path.abspath(args.token_file)
    if args.screenshot_dir is not None:
        overrides["screenshot_dir"] = os.path.abspath(args.screenshot_dir)
    if args.log_file is not None:
        overrides["log_file"] = os.path.abspath(args.log_file)
    if args.asset_root:
        overrides["asset_roots"] = tuple(os.path.abspath(root) for root in args.asset_root)
    if args.expected_account is not None:
        overrides["expected_account_id"] = args.expected_account.strip()
    if args.trusted_account_source is not None:
        overrides["trusted_account_source"] = args.trusted_account_source
    if args.assume_client_version is not None:
        overrides["assumed_client_version"] = args.assume_client_version.strip()
    config = dataclasses.replace(base, **overrides)
    config.validate()
    return config


def resolve_runtime_token(config: ExecutorConfig, *, logger: logging.Logger) -> str:
    """读取/生成 token；token 内容绝不写日志，也不出现在错误响应里。"""
    if config.token:
        return validate_token(config.token)
    env_token = os.environ.get("DSH_MOMENTS_DESKTOP_TOKEN")
    token_file = config.token_file
    if token_file and os.path.exists(token_file):
        token = read_token_file(token_file)
        logger.info("已从 token 文件读取 token（内容不写入日志）：%s", token_file)
        return token
    if token_file:
        if env_token:
            token = validate_token(env_token)
        else:
            import secrets

            token = secrets.token_hex(32)
        write_token_file(token_file, token, logger=logger)
        logger.info("已生成 token 文件（内容不写入日志）：%s", token_file)
        return token
    if env_token:
        return validate_token(env_token)
    default_file = os.path.abspath(DEFAULT_TOKEN_FILE)
    import secrets

    token = secrets.token_hex(32)
    write_token_file(default_file, token, logger=logger)
    logger.info("未指定 token 文件，已生成默认 token 文件（内容不写入日志）：%s", default_file)
    return token


def _install_signal_handlers(server: ExecutorHTTPServer, app: ExecutorApp, logger: logging.Logger) -> None:
    def _handler(signum: int, _frame: Any) -> None:
        logger.info("收到信号 %s，准备优雅关闭桌面执行器", signum)
        app.request_shutdown()

    signals = [signal.SIGINT, signal.SIGTERM]
    # Windows 控制台 Ctrl+Break 映射为 SIGBREAK；也纳入优雅关闭。
    sigbreak = getattr(signal, "SIGBREAK", None)
    if sigbreak is not None:
        signals.append(sigbreak)
    for sig in signals:
        try:
            signal.signal(sig, _handler)
        except (ValueError, OSError, AttributeError):  # 非主线程或平台不支持
            continue


def run_server(config: ExecutorConfig, *, driver: WechatDriver | None = None, logger: logging.Logger | None = None) -> int:
    """启动并阻塞运行服务；供 main 与测试复用。"""
    log = logger or _LOGGER
    # 几何 profile 使用物理像素：必须在任何窗口/鼠标调用前完成 DPI 感知。
    log.info("进程 DPI 感知：%s", ensure_dpi_aware())
    token = resolve_runtime_token(config, logger=log)
    try:
        server, app = create_server(config, driver=driver, token=token, logger=log)
    except OSError as exc:
        log.error("无法绑定 %s:%s：%s", config.bind_host, config.port, exc)
        return 2
    _install_signal_handlers(server, app, log)
    host, port = server.server_address[0], server.server_address[1]
    log.info(
        "桌面执行器已启动：http://%s:%s mode=%s driver=%s allowPublish=%s geometryAllowPublish=%s",
        host,
        port,
        config.mode,
        config.driver,
        config.effective_allow_publish,
        config.effective_geometry_publish,
    )
    try:
        server.serve_forever(poll_interval=0.2)
    except KeyboardInterrupt:  # pragma: no cover - 交互式终端
        log.info("收到键盘中断，正在关闭")
    finally:
        app.request_shutdown()
        server.server_close()
        log.info("桌面执行器已停止")
    return 0


def main(argv: list[str] | None = None) -> int:
    parser = build_parser()
    args = parser.parse_args(argv)
    try:
        config = build_config(args)
    except ConfigError as exc:
        print(f"配置错误：{exc}", file=sys.stderr)
        return 2
    except Exception as exc:  # pragma: no cover - 防御性
        print(f"启动失败：{type(exc).__name__}: {exc}", file=sys.stderr)
        return 2
    logger = configure_logging(config.log_file)
    try:
        return run_server(config, logger=logger)
    except ConfigError as exc:
        logger.error("配置错误：%s", exc)
        print(f"配置错误：{exc}", file=sys.stderr)
        return 2
    except Exception as exc:  # pragma: no cover - 顶层兜底
        logger.exception("桌面执行器异常退出")
        print(f"桌面执行器异常退出：{type(exc).__name__}", file=sys.stderr)
        return 1


if __name__ == "__main__":
    raise SystemExit(main())
