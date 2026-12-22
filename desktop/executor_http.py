from __future__ import annotations

import json
import logging
import os
import threading
import time
from http.server import BaseHTTPRequestHandler, ThreadingHTTPServer
from typing import Any, Mapping
from urllib.parse import unquote, urlsplit
from .config import ExecutorConfig, MAX_BODY_BYTES, VERSION, validate_token
from .executor_app import ExecutorApp
from .wechat_driver import WechatDriver


MAX_REQUEST_LOG_PATH = 200


class _HttpError(Exception):
    def __init__(
        self,
        status: int,
        payload: dict[str, Any],
        *,
        headers: Mapping[str, str] | None = None,
        close: bool = False,
    ) -> None:
        super().__init__(payload.get("message", ""))
        self.status = status
        self.payload = payload
        self.headers = dict(headers or {})
        self.close = close


_EXACT_ROUTES: dict[str, tuple[frozenset[str], str]] = {
    "/health": (frozenset({"GET"}), "health"),
    "/wechat/status": (frozenset({"GET"}), "status"),
    "/moments/prepare": (frozenset({"POST"}), "prepare"),
    "/moments/publish": (frozenset({"POST"}), "publish"),
    "/moments/delete": (frozenset({"POST"}), "delete"),
    "/moments/cancel": (frozenset({"POST"}), "cancel"),
}
_PREFIX_ROUTES: tuple[tuple[str, frozenset[str], str], ...] = (
    ("/moments/preview/", frozenset({"GET"}), "preview"),
    ("/moments/verify/", frozenset({"GET"}), "verify"),
)


class ExecutorRequestHandler(BaseHTTPRequestHandler):
    """受限 JSON over HTTP 的请求处理器。"""

    server_version = f"DSHMomentsDesktop/{VERSION}"
    sys_version = ""
    protocol_version = "HTTP/1.1"

    # 避免把默认访问日志写到 stderr 且不受脱敏控制。
    def log_message(self, format: str, *args: Any) -> None:  # noqa: A002 - 覆盖父类签名
        app = getattr(self.server, "app", None)
        if app is not None:
            app.logger.debug("http %s - %s", format % args, getattr(self, "address_string", lambda: "-")())

    # -- 入口 -------------------------------------------------------------

    def setup(self) -> None:
        super().setup()
        try:
            self.connection.settimeout(30.0)
        except OSError:  # pragma: no cover
            pass

    def do_GET(self) -> None:  # noqa: N802 - 父类约定
        self._dispatch()

    def do_POST(self) -> None:  # noqa: N802
        self._dispatch()

    def do_PUT(self) -> None:  # noqa: N802
        self._dispatch()

    def do_DELETE(self) -> None:  # noqa: N802
        self._dispatch()

    def do_PATCH(self) -> None:  # noqa: N802
        self._dispatch()

    def do_OPTIONS(self) -> None:  # noqa: N802
        self._dispatch()

    def do_HEAD(self) -> None:  # noqa: N802
        self._dispatch()

    # -- 路由与分发 -------------------------------------------------------

    def _dispatch(self) -> None:
        app: ExecutorApp = self.server.app  # type: ignore[attr-defined]
        started = time.monotonic()
        method = self.command.upper()
        path, malformed = self._parse_target()
        status = 500
        try:
            if malformed:
                raise _HttpError(404, {"ok": False, "errorCode": "NOT_FOUND", "message": "请求路径非法"})
            if not app.authorize(self.headers.get("X-Moments-Token")):
                raise _HttpError(
                    401,
                    {"ok": False, "errorCode": "UNAUTHORIZED", "message": "token 缺失或错误"},
                )
            resolved = self._resolve_route(path)
            if resolved is None:
                raise _HttpError(404, {"ok": False, "errorCode": "NOT_FOUND", "message": "未知端点"})
            allowed, handler, parameter = resolved
            if method not in allowed:
                raise _HttpError(
                    405,
                    {"ok": False, "errorCode": "METHOD_NOT_ALLOWED", "message": "该端点不支持此 HTTP 方法"},
                    headers={"Allow": ", ".join(sorted(allowed))},
                )
            if handler in ("health", "status"):
                payload = app.health() if handler == "health" else app.status()
                self._send_json(200, payload)
                status = 200
            elif handler in ("prepare", "publish", "delete", "cancel"):
                body = self._read_json_body()
                if handler == "prepare":
                    payload = app.prepare(body)
                elif handler == "publish":
                    payload = app.publish(body)
                elif handler == "delete":
                    payload = app.delete(body)
                else:
                    code, payload = app.cancel(body)
                    self._send_json(code, payload)
                    status = code
                    return
                self._send_json(200, payload)
                status = 200
            elif handler == "preview":
                code, body, content_type = app.preview(parameter or "")
                status = code
                if content_type == "image/png":
                    self._send_bytes(code, body, content_type)
                else:
                    self._send_json(code, body)
            elif handler == "verify":
                code, payload = app.verify(parameter or "")
                self._send_json(code, payload)
                status = code
            else:  # pragma: no cover - 路由表与分发不一致属于编码错误
                raise _HttpError(404, {"ok": False, "errorCode": "NOT_FOUND", "message": "未知端点"})
        except _HttpError as error:
            status = error.status
            # 错误响应统一关闭连接：未知端点/鉴权失败时请求体未读取，保持长连接会破坏下一次请求解析。
            self._send_json(error.status, error.payload, extra_headers=error.headers, close=True)
        except (BrokenPipeError, ConnectionResetError):
            status = 0
            app.logger.debug("客户端提前断开连接 path=%s", _safe_log_path(path))
        except Exception as exc:
            app.logger.exception("HTTP 处理器未预期异常 path=%s", _safe_log_path(path))
            status = 200
            try:
                self._send_json(
                    200,
                    {"ok": False, "errorCode": "INTERNAL_ERROR", "message": f"内部错误（{type(exc).__name__}）"},
                )
            except (BrokenPipeError, ConnectionResetError):
                pass
        finally:
            app.logger.info(
                "http %s %s -> %s %.0fms",
                method,
                _safe_log_path(path),
                status,
                (time.monotonic() - started) * 1000,
            )

    def _parse_target(self) -> tuple[str, bool]:
        raw = self.path or "/"
        try:
            split = urlsplit(raw)
        except ValueError:
            return raw, True
        path = unquote(split.path or "/")
        if not path.startswith("/") or "\x00" in path:
            return path, True
        return path, False

    def _resolve_route(self, path: str) -> tuple[frozenset[str], str, str | None] | None:
        exact = _EXACT_ROUTES.get(path)
        if exact is not None:
            return exact[0], exact[1], None
        for prefix, allowed, handler in _PREFIX_ROUTES:
            if path.startswith(prefix):
                return allowed, handler, path[len(prefix):]
        return None

    # -- 请求体 -----------------------------------------------------------

    def _read_json_body(self) -> Mapping[str, Any]:
        raw_length = self.headers.get("Content-Length")
        if raw_length is None:
            raise _HttpError(
                200,
                {"ok": False, "errorCode": "BAD_REQUEST", "message": "缺少 Content-Length"},
                close=True,
            )
        try:
            length = int(raw_length)
        except (TypeError, ValueError):
            raise _HttpError(
                200,
                {"ok": False, "errorCode": "BAD_REQUEST", "message": "Content-Length 非法"},
                close=True,
            )
        if length < 0 or length > MAX_BODY_BYTES:
            raise _HttpError(
                200,
                {"ok": False, "errorCode": "BAD_REQUEST", "message": f"请求体超过上限 {MAX_BODY_BYTES} 字节"},
                close=True,
            )
        try:
            raw = self.rfile.read(length)
        except OSError:
            raise _HttpError(
                200,
                {"ok": False, "errorCode": "BAD_REQUEST", "message": "读取请求体失败"},
                close=True,
            )
        if len(raw) != length:
            raise _HttpError(
                200,
                {"ok": False, "errorCode": "BAD_REQUEST", "message": "请求体不完整"},
                close=True,
            )
        try:
            parsed = json.loads(raw.decode("utf-8"))
        except (UnicodeDecodeError, json.JSONDecodeError):
            raise _HttpError(200, {"ok": False, "errorCode": "BAD_REQUEST", "message": "请求体不是合法 JSON"})
        if not isinstance(parsed, Mapping):
            raise _HttpError(200, {"ok": False, "errorCode": "BAD_REQUEST", "message": "请求体必须是 JSON 对象"})
        return parsed

    # -- 响应 -------------------------------------------------------------

    def _send_json(
        self,
        status: int,
        payload: Mapping[str, Any],
        *,
        extra_headers: Mapping[str, str] | None = None,
        close: bool = False,
    ) -> None:
        body = json.dumps(payload, ensure_ascii=False, separators=(",", ":")).encode("utf-8")
        self._send_bytes(status, body, "application/json; charset=utf-8", extra_headers=extra_headers, close=close)

    def _send_bytes(
        self,
        status: int,
        body: bytes,
        content_type: str,
        *,
        extra_headers: Mapping[str, str] | None = None,
        close: bool = False,
    ) -> None:
        self.send_response(status)
        self.send_header("Content-Type", content_type)
        self.send_header("Content-Length", str(len(body)))
        self.send_header("Cache-Control", "no-store")
        self.send_header("X-Content-Type-Options", "nosniff")
        if extra_headers:
            for key, value in extra_headers.items():
                self.send_header(key, value)
        if close:
            self.close_connection = True
            self.send_header("Connection", "close")
        self.end_headers()
        if self.command != "HEAD":
            try:
                self.wfile.write(body)
                self.wfile.flush()
            except (BrokenPipeError, ConnectionResetError):
                self.close_connection = True


class ExecutorHTTPServer(ThreadingHTTPServer):
    """带应用状态的多线程 HTTP 服务；只应绑定回环地址。"""

    daemon_threads = True
    allow_reuse_address = os.name != "nt"

    def __init__(self, server_address: tuple[str, int], app: ExecutorApp) -> None:
        self.app = app
        super().__init__(server_address, ExecutorRequestHandler)


def create_server(
    config: ExecutorConfig,
    *,
    driver: WechatDriver | None = None,
    token: str,
    logger: logging.Logger | None = None,
) -> tuple[ExecutorHTTPServer, ExecutorApp]:
    """创建（但不启动）HTTP 服务；测试可用 port=0 取临时端口。"""
    config.validate()
    config.token = validate_token(token)
    app = ExecutorApp(config, driver=driver, token=token, logger=logger)
    server = ExecutorHTTPServer((config.bind_host, config.port), app)

    def _shutdown() -> None:
        if not getattr(server, "_shutdown_started", False):
            server._shutdown_started = True  # type: ignore[attr-defined]
            threading.Thread(target=server.shutdown, name="desktop-shutdown", daemon=True).start()

    app.attach_shutdown(_shutdown)
    return server, app


def _safe_log_path(path: str | None) -> str:
    """日志只保留路径的安全短形式，避免换行/控制字符注入日志。"""
    if not path:
        return "-"
    cleaned = "".join(ch if ch.isprintable() and ch not in "\r\n" else "?" for ch in path)
    return cleaned[:MAX_REQUEST_LOG_PATH]
