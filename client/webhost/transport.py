"""Local HTTP transport, static assets and the authenticated API proxy."""

from __future__ import annotations

import json
import mimetypes
import urllib.error
import urllib.parse
import urllib.request
from http.server import BaseHTTPRequestHandler
from pathlib import Path

from client.webhost import settings
from client.webhost.state import ClientState


MAX_BODY = 16 * 1024 * 1024


class HttpTransport(BaseHTTPRequestHandler):
    server_version = "DSH Moments Client"
    def end_headers(self):
        origin = getattr(self.server, "panel_origin", None)
        if origin:
            self.send_header("Content-Security-Policy", "frame-ancestors " + origin)
        super().end_headers()

    state: ClientState  # 由 run_server 注入

    def log_message(self, fmt: str, *args) -> None:  # noqa: N802
        # 默认日志会打印 path；不打印 query（可能包含敏感内容）
        path = (self.path or "").split("?", 1)[0]
        print(f"[client] {self.command} {path} -> {args[1] if len(args) > 1 else ''}".strip(), flush=True)

    # -- 基础工具 -------------------------------------------------------

    def _send_json(self, status: int, payload: dict, extra_headers: dict | None = None) -> None:
        raw = json.dumps(payload, ensure_ascii=False).encode("utf-8")
        self.send_response(status)
        self.send_header("Content-Type", "application/json; charset=utf-8")
        self.send_header("Content-Length", str(len(raw)))
        self.send_header("Cache-Control", "no-store")
        self.send_header("X-Content-Type-Options", "nosniff")
        if extra_headers:
            for key, value in extra_headers.items():
                self.send_header(key, value)
        self.end_headers()
        self.wfile.write(raw)

    def _send_error_json(self, status: int, message: str, code: str | None = None) -> None:
        payload = {"ok": False, "message": message}
        if code:
            payload["errorCode"] = code
        self._send_json(status, payload)

    def _read_body(self) -> bytes:
        try:
            length = int(self.headers.get("Content-Length", "0") or "0")
        except ValueError:
            raise ValueError("Content-Length 非法")
        if length < 0 or length > MAX_BODY:
            raise ValueError("请求体过大")
        return self.rfile.read(length) if length else b""

    def _is_loopback_request(self) -> bool:
        address = self.client_address[0]
        if address not in ("127.0.0.1", "::1", "::ffff:127.0.0.1"):
            return False
        # 代理持有管理令牌，必须阻断恶意网站跨站请求及 DNS rebinding。
        host = self.headers.get("Host", "")
        allowed = {f"127.0.0.1:{self.server.server_port}", f"localhost:{self.server.server_port}"}
        if host not in allowed:
            return False
        origin = self.headers.get("Origin")
        if origin and origin not in {f"http://{item}" for item in allowed}:
            return False
        if self.headers.get("Sec-Fetch-Site") == "cross-site":
            # Desktop embeds just the initial document across origins. Its CSP
            # restricts the parent, and every API still requires local requests.
            return (getattr(self.server, "panel_origin", None) == "dsh-app://app"
                    and self.command == "GET" and self.path == "/?dsh=1"
                    and self.headers.get("Sec-Fetch-Dest") == "iframe")

        return True

    def _drain_rejected_body(self) -> None:
        """403 前读掉有界请求体：未读的小 body 可能让 Windows 先重置连接。"""
        previous_timeout = self.connection.gettimeout()
        try:
            length = int(self.headers.get("Content-Length", "0"))
            if 0 < length <= 65536:
                self.connection.settimeout(.5)
                self.rfile.read(length)
        except (OSError, ValueError):
            pass
        finally:
            self.connection.settimeout(previous_timeout)

    def _handle_proxy_write(self, method: str) -> None:
        if not self._is_loopback_request():
            self._drain_rejected_body()
            self._send_error_json(403, "拒绝非本机或跨站请求")
            return
        path = self.path.split("?", 1)[0]
        if path.startswith("/proxy/api/"):
            self._proxy(method, path)
        else:
            self._send_error_json(404, "未知端点")

    def do_DELETE(self) -> None:  # noqa: N802
        # 长期记忆与社交记忆的删除端点都由本机管理 API 提供；
        # 仍只接受本机回环请求，令牌只在服务端注入。
        self._handle_proxy_write("DELETE")

    def do_PATCH(self) -> None:  # noqa: N802
        # 社交记忆人物印象修正（PATCH /proxy/api/chat-memory/members/<id>）
        self._handle_proxy_write("PATCH")

    def _safe_web_path(self, url_path: str) -> Path | None:
        relative = urllib.parse.unquote(url_path).lstrip("/")
        if relative == "" or relative.endswith("/"):
            relative = relative + "index.html"
        candidate = (settings.WEB_ROOT / relative).resolve()
        try:
            candidate.relative_to(settings.WEB_ROOT.resolve())
        except ValueError:
            return None
        return candidate

    # -- 路由 -----------------------------------------------------------

    def _serve_static(self, path: str) -> None:
        if path in ("/", "/index.html"):
            target = settings.WEB_ROOT / "index.html"
        else:
            target = self._safe_web_path(path)
        if target is None or not target.is_file():
            # SPA 回退：无扩展名路径返回 index.html
            if "." not in Path(path).name:
                target = settings.WEB_ROOT / "index.html"
            else:
                self._send_error_json(404, "文件不存在")
                return
        target = self.state.panel_assets.resolve(target)
        try:
            data = target.read_bytes()
        except OSError:
            self._send_error_json(500, "读取前端文件失败")
            return
        mime = {".js": "text/javascript", ".css": "text/css"}.get(target.suffix.lower())
        if mime is None:
            mime, _ = mimetypes.guess_type(str(target))
        mime = mime or "application/octet-stream"
        if mime.startswith("text/") or mime in ("application/javascript", "application/json"):
            mime += "; charset=utf-8"
        self.send_response(200)
        self.send_header("Content-Type", mime)
        self.send_header("Content-Length", str(len(data)))
        self.send_header("Cache-Control", "no-store")
        self.send_header("X-Content-Type-Options", "nosniff")
        self.end_headers()
        self.wfile.write(data)

    # -- 管理 API 代理 ---------------------------------------------------

    def _proxy(self, method: str, path: str) -> None:
        target_path = path[len("/proxy"):]
        if not target_path.startswith("/api/"):
            self._send_error_json(400, "代理只允许 /api/ 端点")
            return
        token = self.state.token()
        if token is None:
            self._send_error_json(
                503,
                f"找不到管理令牌文件：{self.state.token_file}；请确认 DSH 插件已启用 adminServer 并重载",
                "TOKEN_MISSING",
            )
            return
        body = self._read_body() if method in ("POST", "PUT", "PATCH") else None
        url = self.state.admin_url + target_path
        request = urllib.request.Request(url, data=body, method=method)
        request.add_header("X-Moments-Token", token)
        if body is not None:
            request.add_header("Content-Type", self.headers.get("Content-Type", "application/json"))
        if method == "POST" and target_path.startswith("/api/tasks/") and target_path.endswith("/publish"):
            # Direct publish may both prepare a photo draft and verify its feed entry.
            timeout = 360
        elif method == "POST" and target_path.startswith("/api/tasks/") and target_path.endswith("/prepare"):
            timeout = 150
        elif target_path.startswith(("/api/workflow/", "/api/chat-memory/sync")):
            timeout = 240
        else:
            timeout = 90
        try:
            with urllib.request.urlopen(request, timeout=timeout) as response:
                payload = response.read()
                self.send_response(response.status)
                self.send_header("Content-Type", response.headers.get("Content-Type", "application/json; charset=utf-8"))
                self.send_header("Content-Length", str(len(payload)))
                self.send_header("Cache-Control", "no-store")
                self.end_headers()
                self.wfile.write(payload)
        except urllib.error.HTTPError as error:
            payload = error.read()
            self.send_response(error.code)
            self.send_header("Content-Type", error.headers.get("Content-Type", "application/json; charset=utf-8"))
            self.send_header("Content-Length", str(len(payload)))
            self.end_headers()
            self.wfile.write(payload)
        except (urllib.error.URLError, TimeoutError, OSError) as error:
            self._send_error_json(
                502,
                f"无法连接 DSH Moments 插件管理 API（{self.state.admin_url}）：{getattr(error, 'reason', error)}",
                "ADMIN_API_UNREACHABLE",
            )
