"""On-demand environment detection and first-run status."""

from __future__ import annotations

import threading
import time

from client.webhost.settings import PROJECT_ROOT, first_run_status


FIRST_RUN_PATH = "/api/client/first-run"
# 首次启动自动配置检测：后台线程计算，结果缓存 10 分钟；HTTP 端点最多等待约 5 秒。
# 超时后返回 needsAutoConfigure=None + reason="检测中"，前端显示加载态并轮询；
# 检测本身绝不写文件，run_server 也不会因为检测阻塞启动。
FIRST_RUN_CACHE_TTL_SECONDS = 600.0
FIRST_RUN_WAIT_SECONDS = 5.0

class AutoConfigureUnavailable(RuntimeError):
    """自动配置核心模块尚未落地或导入失败；运行时映射为 503，不影响客户端启动。"""


def load_auto_configure():
    """按需导入 client.auto_configure；模块缺失时抛 AutoConfigureUnavailable。

    不能放在模块顶层导入：核心模块由独立任务并行开发，缺失时客户端仍必须能启动。
    """
    try:
        from client import auto_configure  # noqa: WPS433 - 运行期导入以容忍模块暂缺
    except ImportError as exc:
        raise AutoConfigureUnavailable("自动配置模块未就绪") from exc
    for name in ("build_plan", "apply_plan", "public_summary"):
        if not callable(getattr(auto_configure, name, None)):
            raise AutoConfigureUnavailable("自动配置模块未就绪")
    return auto_configure


def auto_configure_error_message(exc: BaseException) -> str:
    message = str(exc).strip()
    return message or "自动配置前置条件不满足，请检查 DSH profile 与 WeChatAgent 配置"

class FirstRunDetectionCache:
    """后台计算首次启动的自动配置检测结果；只缓存脱敏摘要。

    检测可能较慢（Reader 探测 3s 超时、进程枚举等），因此单独线程计算：
    HTTP 端点最多等待 ``FIRST_RUN_WAIT_SECONDS``，超时返回 pending，绝不阻塞服务器启动。
    结果缓存 ``FIRST_RUN_CACHE_TTL_SECONDS``；``refresh=1`` 强制重算。
    """

    def __init__(self, ttl: float = FIRST_RUN_CACHE_TTL_SECONDS) -> None:
        self._ttl = ttl
        self._lock = threading.Lock()
        self._thread: threading.Thread | None = None
        self._done = threading.Event()
        self._done.set()
        self._generation = 0
        self._checked = False
        self._finished_at: float | None = None
        self._finished_monotonic = 0.0
        self._needs: bool | None = None
        self._summary: dict | None = None
        self._reason = ""
        self._error_code: str | None = None

    def reset(self) -> None:
        """丢弃缓存（测试/写入配置后使用）；不等待仍在跑的旧线程。"""
        with self._lock:
            self._generation += 1
            self._thread = None
            self._done = threading.Event()
            self._done.set()
            self._checked = False
            self._finished_at = None
            self._finished_monotonic = 0.0
            self._needs = None
            self._summary = None
            self._reason = ""
            self._error_code = None

    def start(self, *, force: bool = False) -> None:
        """确保后台检测已开始；缓存仍新鲜时不重复计算。立即返回。"""
        with self._lock:
            if self._thread is not None and self._thread.is_alive():
                return
            fresh = (
                self._checked
                and self._finished_monotonic > 0
                and time.monotonic() - self._finished_monotonic < self._ttl
            )
            if fresh and not force:
                return
            self._checked = False
            self._done = threading.Event()
            self._generation += 1
            generation = self._generation
            thread = threading.Thread(
                target=self._run,
                args=(generation,),
                name="first-run-auto-configure",
                daemon=True,
            )
            self._thread = thread
            # 在锁内 start：保证其他线程看到 self._thread 时它已经可运行。
            thread.start()

    def wait(self, seconds: float) -> None:
        with self._lock:
            event = self._done
        if seconds and seconds > 0:
            event.wait(seconds)

    def snapshot(self) -> dict:
        with self._lock:
            if not self._checked:
                return {
                    "needsAutoConfigure": None,
                    "autoConfigure": None,
                    "reason": "检测中",
                    "checkedAt": None,
                }
            return {
                "needsAutoConfigure": self._needs,
                "autoConfigure": self._summary,
                "reason": self._reason,
                "checkedAt": self._finished_at,
            }

    def _run(self, generation: int) -> None:
        summary: dict | None = None
        needs: bool | None = False
        reason = ""
        error_code: str | None = None
        try:
            module = load_auto_configure()
            plan = module.build_plan(PROJECT_ROOT)
            raw_summary = module.public_summary(plan)
            if not isinstance(raw_summary, dict):
                raise ValueError("自动配置模块返回了无效的检测结果")
            summary = dict(raw_summary)
            errors = [str(item).strip() for item in (summary.get("errors") or []) if str(item).strip()]
            missing = not summary.get("profile") or not summary.get("patchPath")
            needs = not errors and not missing
            if errors:
                reason = "；".join(errors[:3])
            elif missing:
                reason = "未检测到可写入的 DSH profile 或 cordis.patch.yml"
        except AutoConfigureUnavailable as exc:
            summary = None
            needs = False
            reason = str(exc) + "；请按教程手工配置"
            error_code = "AUTO_CONFIGURE_UNAVAILABLE"
        except Exception as exc:  # 检测失败必须降级，不能拖垮客户端
            summary = None
            needs = False
            reason = f"自动配置检测失败（{type(exc).__name__}），请按教程手工配置"
        with self._lock:
            if generation != self._generation:
                return  # 已被 reset；丢弃过期结果
            self._checked = True
            self._needs = needs
            self._summary = summary
            self._reason = reason
            self._error_code = error_code
            self._finished_at = time.time()
            self._finished_monotonic = time.monotonic()
            self._thread = None
            self._done.set()


_first_run_detection = FirstRunDetectionCache()


def start_first_run_detection() -> None:
    """启动时预触发首次启动检测：只开后台线程，立即返回，绝不写文件。"""
    try:
        if not first_run_status()["firstRun"]:
            return
        _first_run_detection.start()
    except Exception as exc:  # 预触发失败不影响启动；前端请求时会再触发
        print(f"[client] 首次启动检测预触发失败：{type(exc).__name__}", flush=True)


def first_run_payload(*, refresh: bool = False, wait_seconds: float | None = None) -> dict:
    """组装 GET /api/client/first-run 的 `data`；检测 pending 时返回 null 并标记“检测中”。"""
    status = first_run_status()
    payload = {
        **status,
        "needsAutoConfigure": False,
        "autoConfigure": None,
        "reason": "",
        "checkedAt": None,
    }
    if not status["firstRun"]:
        payload["reason"] = "已完成首次配置"
        return payload
    if wait_seconds is None:
        wait_seconds = FIRST_RUN_WAIT_SECONDS
    _first_run_detection.start(force=refresh)
    _first_run_detection.wait(wait_seconds)
    payload.update(_first_run_detection.snapshot())
    return payload
