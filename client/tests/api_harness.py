from __future__ import annotations

import unittest
from pathlib import Path

from client.api_client import AdminApiClient, ApiError
from client.tests import make_test_tmp
from client.tests.fake_admin_server import FakeAdminServer


class ApiClientTestBase(unittest.TestCase):
    def setUp(self) -> None:
        self._tmp = make_test_tmp("moments-client-test-")
        self.addCleanup(self._tmp.cleanup)
        self.server = FakeAdminServer().start()
        self.addCleanup(self.server.stop)
        self.token_file = Path(self._tmp.name) / "admin-token.txt"
        self._write_token(self.server.token)
        self.client = AdminApiClient(self.server.base_url, self.token_file)

    # -- 辅助 ----------------------------------------------------------
    def _write_token(self, token: str) -> None:
        self.token_file.write_text(token + "\n", encoding="utf-8")

    def _client(self, **kwargs: object) -> AdminApiClient:
        return AdminApiClient(self.server.base_url, self.token_file, **kwargs)  # type: ignore[arg-type]

    def assert_no_token(self, text: str, token: str) -> None:
        self.assertNotIn(token, text)
        self.assertNotIn(token[:16], text)

    def assert_api_error(self, error: ApiError, *, kind: str, status: int | None = None) -> None:
        self.assertIsInstance(error, ApiError)
        self.assertEqual(error.kind, kind, msg=str(error))
        if status is not None:
            self.assertEqual(error.status, status)
