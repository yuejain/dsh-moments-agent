from __future__ import annotations

import json
import threading
from types import SimpleNamespace
from unittest.mock import patch

from client import server as client_server
from client.tests.web_harness import FakeAdminHandler, TOKEN, WebServerTestBase, http_json
from client.webhost import desktop_routes


class LocalSettingsTests(WebServerTestBase):
    def test_panel_defaults_to_quiet_and_keeps_explicit_choice(self):
        self.assertEqual(client_server.load_input_mode(panel=True), "quiet")
        self.assertEqual(client_server.load_input_mode(), "foreground")
        (self.case_dir / "desktop-input.json").write_text('{"mode":"background"}', encoding="utf8")
        self.assertEqual(client_server.load_input_mode(panel=True), "background")

    def test_input_mode_persists_without_changing_running_driver(self):
        from desktop.config import ExecutorConfig
        self.state.executor = SimpleNamespace(app=SimpleNamespace(config=ExecutorConfig(),
            _exec_lock=threading.Lock(), _driver=SimpleNamespace(_editor_open=False)))
        endpoint = self.base + "/api/client/input-mode"
        headers = {"X-Requested-With": "DSHMomentsClient"}
        self.assertEqual(http_json(endpoint, "POST", {"mode":"background"})[0],403)
        status,_,raw = http_json(endpoint, "POST", {"mode":"background"}, headers=headers)
        self.assertEqual(status,200)
        self.assertTrue(json.loads(raw)["data"]["restartRequired"])
        self.assertEqual(client_server.load_input_mode(),"background")
        self.assertFalse(self.state.executor.app.config.geometry_background_input)
        self._write_client_config_file()
        self.assertEqual(client_server.load_input_mode(),"background")
        self.state.executor.app._driver._editor_open=True
        self.assertNotEqual(http_json(endpoint,"POST",{"mode":"foreground"},headers=headers)[0],200)
        self.assertEqual(client_server.load_input_mode(),"background")
        self.state.executor.app._driver._editor_open=False
        self.state.executor.app._exec_lock.acquire()
        try:
            self.assertNotEqual(http_json(endpoint,"POST",{"mode":"foreground"},headers=headers)[0],200)
        finally:self.state.executor.app._exec_lock.release()

    def test_readonly_discovery_and_locator_endpoints(self):
        for endpoint in ('/api/client/discovery','/api/client/locate-controls'):
            self.assertEqual(http_json(self.base+endpoint,headers={'Origin':'https://outside.example'})[0],403)
        with patch('client.discovery.discover',return_value={'plugins':[], 'suggestedClientConfig':None}):
            status,_,raw=http_json(self.base+'/api/client/discovery?refresh=1')
            self.assertEqual(status,200)
            self.assertNotIn(TOKEN,raw.decode())
        desktop_routes._discovery_cache = None
        previous=self.state.executor
        self.state.executor=None
        try:
            status,_,raw=http_json(self.base+'/api/client/locate-controls')
            self.assertEqual(status,200)
            self.assertFalse(json.loads(raw)['data']['supported'])
        finally:self.state.executor=previous

    def test_saved_connection_is_applied_without_restart(self):
        previous = (self.state.admin_url, self.state.token_file, self.state.data_dir, self.state.executor)
        self.state.executor = None
        try:
            payload = {"baseUrl": f"http://127.0.0.1:{self.admin.server_address[1]}/", "tokenFile": str(self.token_file), "dataDir": str(self.tmp)}
            status, _, raw = http_json(self.base + "/api/client/config", "POST", payload)
            self.assertEqual(status, 200)
            saved = json.loads(raw)["data"]
            self.assertFalse(saved["restartRequired"])
            self.assertEqual(self.state.admin_url, payload["baseUrl"].rstrip("/"))
            _, _, readback = http_json(self.base + "/api/client/config")
            self.assertEqual(json.loads(readback)["data"]["tokenFile"], saved["tokenFile"])
            self.assertEqual(http_json(self.base + "/proxy/api/health")[0], 200)
        finally:
            self.state.admin_url, self.state.token_file, self.state.data_dir, self.state.executor = previous

    def test_embedded_data_path_requires_restart_and_busy_connection_is_rejected(self):
        previous = (self.state.admin_url, self.state.token_file, self.state.data_dir, self.state.executor)
        lock = threading.Lock()
        from desktop.config import ExecutorConfig
        self.state.executor = SimpleNamespace(app=SimpleNamespace(config=ExecutorConfig(), _exec_lock=lock))
        try:
            payload = {"baseUrl": self.state.admin_url, "tokenFile": str(self.state.token_file), "dataDir": str(self.tmp / "next-data")}
            status, _, raw = http_json(self.base + "/api/client/config", "POST", payload)
            self.assertEqual(status, 200)
            self.assertTrue(json.loads(raw)["data"]["restartRequired"])
            self.assertEqual(self.state.data_dir, previous[2])
            lock.acquire()
            payload["baseUrl"] = "http://127.0.0.1:19799"
            self.assertEqual(http_json(self.base + "/api/client/config", "POST", payload)[0], 400)
            self.assertEqual(self.state.admin_url, previous[0])
        finally:
            if lock.locked(): lock.release()
            self.state.admin_url, self.state.token_file, self.state.data_dir, self.state.executor = previous

    def test_cross_site_and_rebinding_are_rejected(self):
        for headers in ({"Origin": "https://example.org"}, {"Host": "attacker.example"}, {"Sec-Fetch-Site": "cross-site"}):
            before = len(FakeAdminHandler.requests)
            status, _, _ = http_json(self.base + "/proxy/api/echo", method="POST", body={}, headers=headers)
            self.assertEqual(status, 403)
            self.assertEqual(len(FakeAdminHandler.requests), before)

    def test_setup_state_defaults_and_persists(self):
        status, _headers, body = http_json(self.base + "/api/client/setup-state")
        self.assertEqual(status, 200)
        state = json.loads(body)["data"]
        self.assertFalse(state["completed"])
        self.assertEqual(state["steps"], {})

        status, _headers, body = http_json(
            self.base + "/api/client/setup-state",
            method="POST",
            body={"steps": {"plugin": True, "wechatagent": True}, "completed": False},
        )
        self.assertEqual(status, 200)
        state = json.loads(body)["data"]
        self.assertTrue(state["steps"]["plugin"])

        status, _headers, body = http_json(self.base + "/api/client/setup-state")
        state = json.loads(body)["data"]
        self.assertTrue(state["steps"]["wechatagent"])
        self.assertFalse(state["completed"])

        status, _headers, body = http_json(
            self.base + "/api/client/setup-state",
            method="POST",
            body={"completed": True},
        )
        self.assertEqual(status, 200)
        state = json.loads(body)["data"]
        self.assertTrue(state["completed"])
        self.assertIsNotNone(state["completedAt"])

    def test_setup_state_rejects_bad_values(self):
        status, _headers, _body = http_json(
            self.base + "/api/client/setup-state",
            method="POST",
            body={"steps": {"plugin": "yes"}},
        )
        self.assertEqual(status, 400)
        status, _headers, _body = http_json(
            self.base + "/api/client/setup-state",
            method="POST",
            body={"completed": "true"},
        )
        self.assertEqual(status, 400)

    # -- 自动配置端点（client/auto_configure.py 由另一任务实现，这里整体替换模块） ------
