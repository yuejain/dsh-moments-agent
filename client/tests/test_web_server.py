from __future__ import annotations

import json
import urllib.request
from pathlib import Path

from client.tests.web_harness import FakeAdminHandler, TOKEN, WebServerTestBase, http_json


class ProxyTests(WebServerTestBase):
    def test_client_info_does_not_expose_token(self):
        status, _headers, body = http_json(self.base + "/api/client/info")
        self.assertEqual(status, 200)
        text = body.decode()
        self.assertIn("DSH Moments Agent", text)
        self.assertNotIn(TOKEN, text)
        self.assertIn("tokenFileExists", text)

    def test_proxy_injects_token(self):
        FakeAdminHandler.requests.clear()
        status, _headers, body = http_json(self.base + "/proxy/api/health")
        self.assertEqual(status, 200)
        payload = json.loads(body)
        self.assertTrue(payload["tokenSeen"])
        self.assertEqual(FakeAdminHandler.requests[0][1], "/api/health")

    def test_proxy_forwards_post_body(self):
        status, _headers, body = http_json(
            self.base + "/proxy/api/echo", method="POST", body={"hello": "世界"}
        )
        self.assertEqual(status, 200)
        payload = json.loads(body)
        self.assertTrue(payload["token"])
        self.assertEqual(json.loads(payload["body"]), {"hello": "世界"})

    def test_proxy_passes_business_error_status(self):
        status, _headers, body = http_json(self.base + "/proxy/api/error")
        self.assertEqual(status, 500)
        self.assertEqual(json.loads(body)["errorCode"], "FAKE")

    def test_proxy_binary_content_type(self):
        status, headers, body = http_json(self.base + "/proxy/api/image")
        self.assertEqual(status, 200)
        self.assertEqual(headers.get("Content-Type"), "image/png")
        self.assertTrue(body.startswith(b"\x89PNG"))

    def test_proxy_delete_forwards_token_and_path(self):
        FakeAdminHandler.requests.clear()
        status, _headers, body = http_json(
            self.base + "/proxy/api/chat-memory/members/imp_demo_0001", method="DELETE"
        )
        self.assertEqual(status, 200)
        self.assertTrue(json.loads(body)["data"]["tokenSeen"])
        self.assertEqual(FakeAdminHandler.requests[-1], ("DELETE", "/api/chat-memory/members/imp_demo_0001", b""))

    def test_proxy_delete_still_supports_saved_memories(self):
        FakeAdminHandler.requests.clear()
        status, _headers, _body = http_json(self.base + "/proxy/api/memories/mem_demo_0001", method="DELETE")
        self.assertEqual(status, 200)
        self.assertEqual(FakeAdminHandler.requests[-1][0], "DELETE")
        self.assertEqual(FakeAdminHandler.requests[-1][1], "/api/memories/mem_demo_0001")

    def test_proxy_patch_forwards_body_and_token(self):
        FakeAdminHandler.requests.clear()
        status, _headers, body = http_json(
            self.base + "/proxy/api/chat-memory/members/imp_demo_0001",
            method="PATCH",
            body={"alias": "群友C"},
        )
        self.assertEqual(status, 200)
        payload = json.loads(body)["data"]
        self.assertTrue(payload["tokenSeen"])
        self.assertEqual(payload["body"], {"alias": "群友C"})
        method, path, forwarded = FakeAdminHandler.requests[-1]
        self.assertEqual((method, path), ("PATCH", "/api/chat-memory/members/imp_demo_0001"))
        self.assertEqual(json.loads(forwarded), {"alias": "群友C"})

    def test_proxy_write_rejects_cross_site(self):
        cases = (
            ("DELETE", {"Origin": "https://example.org"}),
            ("DELETE", {"Host": "attacker.example"}),
            ("PATCH", {"Sec-Fetch-Site": "cross-site"}),
        )
        for method, headers in cases:
            before = len(FakeAdminHandler.requests)
            status, _headers, _body = http_json(
                self.base + "/proxy/api/chat-memory/members/imp_demo_0001",
                method=method,
                body={} if method == "PATCH" else None,
                headers=headers,
            )
            self.assertEqual(status, 403, (method, headers))
            self.assertEqual(len(FakeAdminHandler.requests), before)

    def test_proxy_write_rejects_non_api_paths(self):
        before = len(FakeAdminHandler.requests)
        self.assertEqual(http_json(self.base + "/proxy/other", method="DELETE")[0], 404)
        self.assertEqual(http_json(self.base + "/proxy/other", method="PATCH", body={})[0], 404)
        self.assertEqual(http_json(self.base + "/api/client/info", method="DELETE")[0], 404)
        self.assertEqual(len(FakeAdminHandler.requests), before)

    def test_proxy_write_passes_business_error_status(self):
        self.assertEqual(http_json(self.base + "/proxy/api/error", method="DELETE")[0], 500)
        self.assertEqual(http_json(self.base + "/proxy/api/error", method="PATCH", body={})[0], 500)

    def test_proxy_write_missing_token_returns_503(self):
        self.state.token_file = Path(self.tmp.name) / "missing-token.txt"
        try:
            status, _headers, body = http_json(
                self.base + "/proxy/api/chat-memory/members/imp_demo_0001", method="DELETE"
            )
            self.assertEqual(status, 503)
            self.assertEqual(json.loads(body)["errorCode"], "TOKEN_MISSING")
        finally:
            self.state.token_file = self.token_file

    def test_missing_token_returns_503(self):
        self.state.token_file = Path(self.tmp.name) / "missing.txt"
        try:
            status, _headers, body = http_json(self.base + "/proxy/api/health")
            self.assertEqual(status, 503)
            self.assertEqual(json.loads(body)["errorCode"], "TOKEN_MISSING")
        finally:
            self.state.token_file = self.token_file

    def test_static_index_and_js(self):
        status, _headers, body = http_json(self.base + "/")
        self.assertEqual(status, 200)
        self.assertIn(b"client", body)
        status, headers, body = http_json(self.base + "/app.js")
        self.assertEqual(status, 200)
        self.assertIn("javascript", headers.get("Content-Type", ""))

    def test_nested_module_and_stylesheet_assets(self):
        for directory, filename, mime, content in [
            ("modules", "navigation.js", "text/javascript", b"export const ready = true;"),
            ("styles", "navigation.css", "text/css", b".nav { display: flex; }"),
        ]:
            with self.subTest(directory=directory):
                folder = self.web_root / directory
                folder.mkdir(exist_ok=True)
                (folder / filename).write_bytes(content)
                with urllib.request.urlopen(f"{self.base}/{directory}/{filename}") as response:
                    self.assertEqual(response.headers.get_content_type(), mime)
                    self.assertEqual(response.read(), content)

    def test_static_traversal_is_rejected(self):
        for path in ("/%2e%2e/client/server.py", "/..%2fclient%2fserver.py", "/%2e%2e%2f%2e%2e%2fWindows%2fwin.ini"):
            status, _headers, body = http_json(self.base + path)
            self.assertIn(status, (404, 403), path)
            self.assertNotIn(b"def run_server", body)
            self.assertNotIn(b"[fonts]", body)

    def test_config_rejects_non_loopback_admin_url(self):
        status, _headers, body = http_json(
            self.base + "/api/client/config",
            method="POST",
            body={"baseUrl": "http://192.168.1.5:18766", "tokenFile": str(self.token_file), "dataDir": self.tmp.name},
        )
        self.assertEqual(status, 400)
        self.assertIn("回环", body.decode())

    def test_open_data_requires_client_header(self):
        status, _headers, body = http_json(self.base + "/api/client/open-data", method="POST", body={})
        self.assertEqual(status, 403)
        self.assertNotIn(TOKEN, body.decode())

    def test_mode_change_requires_client_header(self):
        status, _, _ = http_json(self.base + "/api/client/publish-mode", method="POST", body={"mode": "POLICY_AUTONOMOUS"})
        self.assertEqual(status, 403)

    def test_ping_updates_heartbeat(self):
        status, _headers, body = http_json(self.base + "/api/client/ping")
        self.assertEqual(status, 200)
        self.assertTrue(self.state.ping_seen)
