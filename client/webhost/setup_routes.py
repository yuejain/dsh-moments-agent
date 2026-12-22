"""Setup progress, detection and confirmed profile changes."""

from __future__ import annotations

import json
import threading
import time

from client.webhost import first_run
from client.webhost.first_run import (
    AutoConfigureUnavailable,
    _first_run_detection,
    auto_configure_error_message,
    first_run_payload,
)
from client.webhost.settings import (
    PROJECT_ROOT,
    load_setup_state,
    redact_home_path,
    save_setup_state,
    write_client_config_for_plan,
)


AUTO_CONFIGURE_PATH = "/api/client/auto-configure"
AUTO_CONFIGURE_FIELDS = ("profile", "apply")
# 自动配置写入串行化：同一进程只允许一个 apply，避免并发写坏 cordis.patch.yml。
_auto_configure_apply_lock = threading.Lock()


class SetupRoutes:
    def _setup_state(self) -> None:
        self._send_json(200, {"ok": True, "data": load_setup_state()})

    def _save_setup_state(self) -> None:
        body = self._read_body()
        try:
            payload = json.loads(body.decode("utf-8") or "{}")
        except (UnicodeDecodeError, json.JSONDecodeError):
            raise ValueError("请求体不是合法 JSON")
        if not isinstance(payload, dict):
            raise ValueError("请求体必须是 JSON 对象")
        state = load_setup_state()
        if "steps" in payload:
            steps = payload["steps"]
            if not isinstance(steps, dict):
                raise ValueError("steps 必须是对象")
            if len(steps) > 32:
                raise ValueError("steps 数量过多")
            for key, value in steps.items():
                if not isinstance(key, str) or not key or len(key) > 64:
                    raise ValueError("step id 非法")
                if not isinstance(value, bool):
                    raise ValueError("step 值必须是布尔")
                state["steps"][key] = value
        if "completed" in payload:
            if not isinstance(payload["completed"], bool):
                raise ValueError("completed 必须是布尔")
            state["completed"] = payload["completed"]
            if state["completed"]:
                state["completedAt"] = time.strftime("%Y-%m-%dT%H:%M:%S%z")
            else:
                state["completedAt"] = None
        save_setup_state(state)
        self._send_json(200, {"ok": True, "data": state})

    # -- 首次启动自动配置引导 --------------------------------------------

    def _first_run(self) -> None:
        """只读：返回是否首次启动 + 后台检测的自动配置摘要；永不写文件。"""
        refresh = "refresh=1" in self.path
        try:
            payload = first_run_payload(refresh=refresh)
        except Exception as exc:  # 首次启动检测失败必须降级，不能阻塞进入应用
            payload = {
                "firstRun": True,
                "setupCompleted": False,
                "configMissing": True,
                "needsAutoConfigure": False,
                "autoConfigure": None,
                "reason": f"首次启动状态检测失败（{type(exc).__name__}），请按教程手工配置",
                "checkedAt": None,
            }
        self._send_json(200, {"ok": True, "data": payload})

    # -- 自动配置（首次配置向导第 06 步） --------------------------------

    def _auto_configure_summary(self, module, plan) -> dict:
        summary = module.public_summary(plan)
        if not isinstance(summary, dict):
            raise ValueError("自动配置模块返回了无效的检测结果")
        return dict(summary)

    def _auto_configure_build(self, module, profile):
        if profile:
            return module.build_plan(PROJECT_ROOT, profile=profile)
        return module.build_plan(PROJECT_ROOT)

    def _auto_configure_plan(self, module, profile):
        """构建计划；计划中的 errors 属于前置条件错误，映射为 400 中文说明。"""
        plan = self._auto_configure_build(module, profile)
        blockers = [str(item).strip() for item in (getattr(plan, "errors", None) or []) if str(item).strip()]
        if blockers:
            message = "；".join(blockers[:4])
            if len(blockers) > 4:
                message += f"；等 {len(blockers)} 项问题"
            raise ValueError(message)
        return plan

    def _auto_configure_preview(self) -> None:
        """只检测、生成预览与摘要；不写任何文件。"""
        try:
            module = first_run.load_auto_configure()
            plan = self._auto_configure_plan(module, None)
            self._send_json(200, {"ok": True, "data": self._auto_configure_summary(module, plan)})
        except AutoConfigureUnavailable as exc:
            self._send_error_json(503, str(exc), "AUTO_CONFIGURE_UNAVAILABLE")
        except ValueError as exc:
            self._send_error_json(400, auto_configure_error_message(exc))
        except Exception as exc:  # 检测失败不能拖垮客户端
            self._send_error_json(500, f"自动配置检测失败：{type(exc).__name__}")

    def _auto_configure_payload(self):
        """解析并校验 POST body：只允许 profile/apply 两个字段。"""
        raw = self._read_body()
        try:
            payload = json.loads(raw.decode("utf-8") or "{}")
        except (UnicodeDecodeError, json.JSONDecodeError):
            raise ValueError("请求体不是合法 JSON")
        if not isinstance(payload, dict):
            raise ValueError("请求体必须是 JSON 对象")
        unknown = sorted(str(key)[:64] for key in payload if key not in AUTO_CONFIGURE_FIELDS)
        if unknown:
            raise ValueError("未知字段：" + "、".join(unknown[:8]))
        profile = payload.get("profile")
        if profile is not None:
            if not isinstance(profile, str):
                raise ValueError("profile 必须是字符串")
            profile = profile.strip() or None
        apply_requested = payload.get("apply", False)
        if not isinstance(apply_requested, bool):
            raise ValueError("apply 必须是布尔值")
        return profile, apply_requested

    def _sync_client_config_after_apply(self, plan, summary: dict) -> dict:
        """apply 成功后把客户端连接指向插件 dataDir；写失败只 warning，不影响插件配置。"""
        public = {"updated": False, "baseUrl": None, "tokenFile": None, "dataDir": None}
        warnings = summary.get("warnings")
        if not isinstance(warnings, list):
            warnings = []
            summary["warnings"] = warnings
        try:
            written = write_client_config_for_plan(self.state, plan, summary)
        except Exception as exc:  # 客户端配置写失败不能推翻已经写入的插件配置
            warnings.append(
                f"客户端连接配置写入失败（{type(exc).__name__}），插件配置已写入；"
                "请在“设置 → 客户端配置”手动填写。"
            )
            return public
        if not written["updated"]:
            warnings.append(
                "未从检测结果确定插件数据目录，客户端连接配置未自动更新；"
                "请在“设置 → 客户端配置”手动填写。"
            )
            return public
        # 写入完成后旧的首次启动检测缓存已过期（changedFields/configMissing 可能变化）。
        _first_run_detection.reset()
        if written.get("restartRequired"):
            warnings.append("客户端数据目录已更新；内置执行器暂保持仅准备，请退出并重新打开 EXE 以使用新令牌和账号。")
        home = getattr(plan, "userHome", "") or ""
        return {
            "updated": True,
            "baseUrl": written["baseUrl"],
            "tokenFile": redact_home_path(written["tokenFile"], home),
            "dataDir": redact_home_path(written["dataDir"], home),
            "restartRequired": written.get("restartRequired", False),
        }

    def _auto_configure_post(self) -> None:
        if self.headers.get("X-Requested-With") != "DSHMomentsClient":
            self._drain_rejected_body()
            self._send_error_json(403, "缺少本机客户端标记")
            return
        try:
            profile, apply_requested = self._auto_configure_payload()
        except ValueError as exc:
            self._send_error_json(400, str(exc))
            return
        if not apply_requested:
            try:
                module = first_run.load_auto_configure()
                plan = self._auto_configure_plan(module, profile)
                self._send_json(200, {"ok": True, "data": self._auto_configure_summary(module, plan)})
            except AutoConfigureUnavailable as exc:
                self._send_error_json(503, str(exc), "AUTO_CONFIGURE_UNAVAILABLE")
            except ValueError as exc:
                self._send_error_json(400, auto_configure_error_message(exc))
            except Exception as exc:
                self._send_error_json(500, f"自动配置检测失败：{type(exc).__name__}")
            return
        # 写入必须串行；构建与写入放在同一把锁内，避免基于过期文件生成计划。
        # 网络响应放在锁外，避免慢客户端拖住下一次写入。
        data = None
        failure = None
        with _auto_configure_apply_lock:
            try:
                module = first_run.load_auto_configure()
                plan = self._auto_configure_plan(module, profile)
                result = module.apply_plan(plan)
                summary = self._auto_configure_summary(module, result)
                summary["applied"] = True
                # public_summary 已脱敏备份路径（home→~）；绝不在这里用原始绝对路径覆盖。
                summary.setdefault("backupPath", None)
                summary["clientConfig"] = self._sync_client_config_after_apply(plan, summary)
                data = summary
            except AutoConfigureUnavailable as exc:
                failure = (503, str(exc), "AUTO_CONFIGURE_UNAVAILABLE")
            except ValueError as exc:
                failure = (400, auto_configure_error_message(exc), None)
            except Exception as exc:  # 未预期异常不伪造成功
                failure = (500, f"自动配置写入失败：{type(exc).__name__}", None)
        if data is not None:
            self._send_json(200, {"ok": True, "data": data})
        else:
            status, message, code = failure
            self._send_error_json(status, message, code)
