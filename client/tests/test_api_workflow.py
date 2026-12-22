from __future__ import annotations

from client.api_client import ApiError
from client.tests.api_harness import ApiClientTestBase


class TestWriteEndpoints(ApiClientTestBase):
    def test_workflow_draft_posts_json(self) -> None:
        result = self.client.workflow_draft(
            topic="测试主题",
            source_type="owner_topic",
            source_evidence="所有者指定",
            motivation="记录一下",
        )
        self.assertFalse(result["silent"])
        self.assertEqual(result["taskId"], "task_demo_0002")
        request = self.server.last_request
        assert request is not None
        self.assertEqual(request["method"], "POST")
        self.assertEqual(request["path"], "/api/workflow/draft")
        self.assertEqual(
            request["body"],
            {
                "topic": "测试主题",
                "sourceType": "owner_topic",
                "sourceEvidence": "所有者指定",
                "motivation": "记录一下",
            },
        )
        self.assertTrue(request["headers"]["content-type"].startswith("application/json"))

    def test_workflow_draft_empty_body(self) -> None:
        self.client.workflow_draft()
        request = self.server.last_request
        assert request is not None
        self.assertEqual(request["body"], {})

    def test_workflow_draft_silent(self) -> None:
        result = self.client.workflow_draft(topic="触发沉默")
        self.assertTrue(result["silent"])
        self.assertIn("reason", result)

    def test_compose_and_review(self) -> None:
        composed = self.client.compose("task_demo_0001", tone="克制", feedback="更具体一点")
        self.assertEqual(composed["review"]["passed"], True)
        request = self.server.last_request
        assert request is not None
        self.assertEqual(request["path"], "/api/tasks/task_demo_0001/compose")
        self.assertEqual(request["body"], {"tone": "克制", "feedback": "更具体一点"})
        reviewed = self.client.review("task_demo_0001")
        self.assertTrue(reviewed["review"]["passed"])
        request = self.server.last_request
        assert request is not None
        self.assertEqual(request["path"], "/api/tasks/task_demo_0001/review")

    def test_request_approval(self) -> None:
        result = self.client.request_approval("task_demo_0001")
        self.assertIn("approval", result)
        self.assertIn("request", result)
        request = self.server.last_request
        assert request is not None
        self.assertEqual(request["path"], "/api/tasks/task_demo_0001/request-approval")

    def test_prepare_posts(self) -> None:
        result = self.client.prepare("task_demo_0001")
        self.assertTrue(result["prepared"])
        self.assertFalse(result["task"]["state"] == "PUBLISHED")
        request = self.server.last_request
        assert request is not None
        self.assertEqual(request["path"], "/api/tasks/task_demo_0001/prepare")

    def test_publish_returns_business_error_code(self) -> None:
        with self.assertRaises(ApiError) as ctx:
            self.client.publish("task_demo_0001")
        error = ctx.exception
        self.assert_api_error(error, kind="business", status=200)
        self.assertEqual(error.error_code, "PUBLISH_MODE_DISABLED")
        self.assertIn("PUBLISH_MODE_DISABLED", error.user_message())
        request = self.server.last_request
        assert request is not None
        self.assertEqual(request["path"], "/api/tasks/task_demo_0001/publish")

    def test_cancel(self) -> None:
        result = self.client.cancel("task_demo_0001")
        self.assertEqual(result["state"], "CANCELLED")
        request = self.server.last_request
        assert request is not None
        self.assertEqual(request["path"], "/api/tasks/task_demo_0001/cancel")

    def test_approve_and_reject(self) -> None:
        approved = self.client.approve("approval_demo_0001", reason="同意")
        self.assertEqual(approved["status"], "approved")
        request = self.server.last_request
        assert request is not None
        self.assertEqual(request["path"], "/api/approvals/approval_demo_0001/approve")
        self.assertEqual(request["body"], {"reason": "同意"})
        rejected = self.client.reject("approval_demo_0001")
        self.assertEqual(rejected["status"], "rejected")
        request = self.server.last_request
        assert request is not None
        self.assertEqual(request["body"], {})

    def test_resolve_uncertain(self) -> None:
        result = self.client.resolve_uncertain("attempt_demo_0001", "PUBLISHED", "已在朋友圈人工核对")
        self.assertIn("attempt", result)
        request = self.server.last_request
        assert request is not None
        self.assertEqual(request["path"], "/api/uncertain/attempt_demo_0001/resolve")
        self.assertEqual(
            request["body"],
            {"resolution": "PUBLISHED", "note": "已在朋友圈人工核对"},
        )

    def test_resolve_uncertain_rejects_invalid_resolution_without_request(self) -> None:
        with self.assertRaises(ApiError) as ctx:
            self.client.resolve_uncertain("attempt_demo_0001", "MAYBE", "note")
        self.assert_api_error(ctx.exception, kind="config")
        self.assertEqual(self.server.requests, [])

    def test_verify_attempt_posts_to_new_endpoint(self) -> None:
        result = self.client.verify_attempt("attempt_demo_0001")
        self.assertTrue(result["verification"]["verified"])
        self.assertEqual(result["task"]["state"], "PUBLISHED")
        request = self.server.last_request
        assert request is not None
        self.assertEqual(request["method"], "POST")
        self.assertEqual(request["path"], "/api/attempts/attempt_demo_0001/verify")
        self.assertEqual(request["body"], {})

    def test_verify_missing_attempt_maps_to_http_error(self) -> None:
        with self.assertRaises(ApiError) as ctx:
            self.client.verify_attempt("attempt_missing")
        error = ctx.exception
        self.assert_api_error(error, kind="http", status=500)
        self.assertIn("发布尝试不存在", str(error))

    def test_control_actions(self) -> None:
        paused = self.client.pause(reason="测试暂停")
        self.assertTrue(paused["paused"])
        request = self.server.last_request
        assert request is not None
        self.assertEqual(request["path"], "/api/pause")
        self.assertEqual(request["body"], {"reason": "测试暂停"})
        resumed = self.client.resume()
        self.assertFalse(resumed["paused"])
        killed = self.client.kill()
        self.assertTrue(killed["killSwitch"])
        unkilled = self.client.unkill()
        self.assertFalse(unkilled["killSwitch"])
