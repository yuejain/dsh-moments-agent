from __future__ import annotations

import os
from dataclasses import dataclass, field
from .executor_paths import _validate_path_string, validate_token
from .executor_protocol import (
    ALLOWED_HOSTS,
    ConfigError,
    DEFAULT_HOST,
    DEFAULT_PORT,
    DEFAULT_SUPPORTED_VERSIONS,
    DRIVERS,
    LOOPBACK_BIND_HOST,
    MAX_ASSETS,
    MAX_ID_LENGTH,
    MAX_TEXT_LENGTH,
    PUBLISH_MODES,
    PUBLISH_MODE_APPROVAL_REQUIRED,
    VERSION_PATTERN,
)


@dataclass
class ExecutorConfig:
    """桌面执行器启动配置。

    路径字段在 CLI 解析后统一转换为绝对路径；测试可直接构造并传临时目录。
    token 使用 repr=False，避免意外打印到日志。
    """

    host: str = DEFAULT_HOST
    port: int = DEFAULT_PORT
    mode: str = "PREPARE_ONLY"
    allow_publish: bool = False
    token: str | None = field(default=None, repr=False)
    token_file: str | None = None
    screenshot_dir: str = os.path.join("data", "desktop", "screenshots")
    asset_roots: tuple[str, ...] = (os.path.join("assets"),)
    log_file: str | None = os.path.join("data", "desktop", "executor.log")
    expected_account_id: str | None = None
    # 账号来源：uia（从微信 UI 读取，默认）或 wechatagent（由插件通过 WeChatAgent
    # Reader/Hook 验证后随请求传入；执行器仍要求与 expected_account_id 完全一致）。
    trusted_account_source: str = "uia"
    # 已人工确认的运行中客户端版本。设置后仅用于支持判定，不改变状态接口的探测结果。
    assumed_client_version: str | None = None
    # 只把真实人工验证过的客户端版本列为支持基线；未验证版本返回 supported=false。
    # 4.1.10.27 为声明基线；本机实测 4.1.15.13 不在列表内，因此 supported=false。
    supported_versions: tuple[str, ...] = DEFAULT_SUPPORTED_VERSIONS
    max_text_length: int = MAX_TEXT_LENGTH
    max_images: int = MAX_ASSETS
    # 同时兼容旧版微信（WeChat.exe）与 4.x 微信（Weixin.exe）。
    wechat_exe_names: tuple[str, ...] = ("WeChat.exe", "Weixin.exe")
    wechat_window_titles: tuple[str, ...] = ("微信", "WeChat", "Weixin")
    wechat_window_classes: tuple[str, ...] = (
        "WeChatMainWndForPC",
        "WeChatLoginWndForPC",
        "WeixinMainWndForPC",
        "Qt51514QWindowIcon",
    )
    # -- 微信 4.x 几何驱动（opt-in） --------------------------------------
    # 默认仍使用 UIA 驱动；geometry 必须显式 --driver geometry 才启用。
    driver: str = "uia"
    # geometry 模式点击发表需要额外显式授权，且仍受 allow_publish + 第二或第三档 约束。
    geometry_allow_publish: bool = False
    geometry_normalize_window: bool = True
    geometry_background_capture: bool = True
    geometry_background_input: bool = False
    geometry_quiet_mode: bool = False
    # 是否强制要求执行器自身具备管理员权限。默认 False = 自动：只有微信进程本身
    # 提权（UIPI 会拦截同完整性输入）时才要求管理员；微信未提权时允许同完整性驱动。
    geometry_require_admin: bool = False
    # OCR 使用 DSH Python 3.12 + desktop/.vendor（winsdk）；None 表示自动探测。
    ocr_python: str | None = None
    # 发布点击后的重试上限（0-2），仅在“编辑器仍打开且按钮仍存在”时允许。
    max_publish_click_retries: int = 1
    retry_backoff_seconds: float = 2.0
    # prepare 阶段（打开编辑器/粘贴）总尝试上限，<=3，只重试白名单可恢复错误。
    max_prepare_attempts: int = 3
    geometry_long_press_ms: int = 900
    geometry_wait_after_click: float = 1.5
    # 右键上下文菜单「粘贴」的安全 fallback 偏移（相对文本区点击点）。
    # 实测微信 4.1.10.27：菜单出现在光标右下方，「粘贴」项中心约 +(40, 34)。
    geometry_paste_fallback_offset: tuple[int, int] = (40, 34)
    geometry_ocr_timeout: float = 20.0
    status_timeout: float = 8.0
    prepare_timeout: float = 60.0
    click_timeout: float = 20.0
    verify_timeout: float = 15.0
    screenshot_timeout: float = 10.0

    # -- 派生属性 ---------------------------------------------------------

    @property
    def effective_allow_publish(self) -> bool:
        """只有显式 --allow-publish 且 mode 为 APPROVAL_REQUIRED 或 POLICY_AUTONOMOUS 才允许点击发表。"""
        return bool(self.allow_publish) and self.mode in (PUBLISH_MODE_APPROVAL_REQUIRED, "POLICY_AUTONOMOUS")

    @property
    def effective_geometry_publish(self) -> bool:
        """geometry 发布权限：在通用发布权限之上再要求 --geometry-allow-publish。"""
        return self.effective_allow_publish and bool(self.geometry_allow_publish)

    @property
    def bind_host(self) -> str:
        """实际绑定的回环地址；localhost/::1 统一收敛到 127.0.0.1。"""
        return LOOPBACK_BIND_HOST

    def validate(self) -> None:
        """校验配置；不合法时抛 ConfigError，调用方必须拒绝启动。"""
        host = (self.host or "").strip().lower()
        if host not in ALLOWED_HOSTS:
            raise ConfigError(
                f"拒绝绑定非回环地址 {self.host!r}：桌面执行器只允许 127.0.0.1 / localhost"
            )
        if not isinstance(self.port, int) or isinstance(self.port, bool):
            raise ConfigError("端口必须是整数")
        if self.port < 0 or self.port > 65535:
            raise ConfigError("端口必须在 0 到 65535 之间")
        mode = (self.mode or "").strip().upper()
        if mode not in PUBLISH_MODES:
            raise ConfigError(
                f"未知发布模式 {self.mode!r}；只允许 {', '.join(sorted(PUBLISH_MODES))}"
            )
        self.mode = mode
        if self.token is not None:
            validate_token(self.token)
        for name, value in (
            ("screenshot_dir", self.screenshot_dir),
            ("log_file", self.log_file),
        ):
            if value is not None:
                _validate_path_string(value, name)
        if not isinstance(self.asset_roots, (tuple, list)) or not self.asset_roots:
            raise ConfigError("asset_roots 必须是非空列表")
        for root in self.asset_roots:
            _validate_path_string(root, "asset_roots[]")
        if self.expected_account_id is not None:
            account = self.expected_account_id.strip()
            if not account:
                self.expected_account_id = None
            elif len(account) > MAX_ID_LENGTH:
                raise ConfigError("expected_account_id 过长")
            else:
                self.expected_account_id = account
        for version in self.supported_versions:
            if not VERSION_PATTERN.match(version):
                raise ConfigError(f"supported_versions 中的版本号格式非法：{version!r}")
        source = (self.trusted_account_source or "uia").strip().lower()
        if source not in ("uia", "local", "wechatagent"):
            raise ConfigError("trusted_account_source 必须是 uia、local 或 wechatagent")
        self.trusted_account_source = source
        if source == "wechatagent" and not self.expected_account_id:
            raise ConfigError("trusted_account_source=wechatagent 时必须配置 expected_account_id")
        if self.assumed_client_version is not None:
            assumed = self.assumed_client_version.strip()
            if not assumed:
                self.assumed_client_version = None
            elif not VERSION_PATTERN.match(assumed):
                raise ConfigError(f"assumed_client_version 版本号格式非法：{assumed!r}")
            elif assumed not in tuple(self.supported_versions):
                raise ConfigError("assumed_client_version 必须包含在 supported_versions 中，先完成人工验证")
            else:
                self.assumed_client_version = assumed
        driver = (self.driver or "uia").strip().lower()
        if driver not in DRIVERS:
            raise ConfigError(f"driver 必须是 uia 或 geometry，收到 {self.driver!r}")
        self.driver = driver
        if not isinstance(self.geometry_allow_publish, bool):
            raise ConfigError("geometry_allow_publish 必须是布尔值")
        if not isinstance(self.geometry_background_input, bool):
            raise ConfigError("geometry_background_input 必须是布尔值")
        if self.geometry_background_input and not self.geometry_background_capture:
            raise ConfigError("后台输入必须启用后台截图")
        if not isinstance(self.geometry_quiet_mode, bool):
            raise ConfigError("geometry_quiet_mode 必须是布尔值")
        if self.geometry_quiet_mode and (self.driver != 'geometry' or not self.geometry_background_input or not self.geometry_background_capture):
            raise ConfigError("隐身接力模式需要 geometry 驱动、后台输入和后台截图")
        if not isinstance(self.geometry_background_capture, bool):
            raise ConfigError("geometry_background_capture 必须是布尔值")
        if not isinstance(self.geometry_normalize_window, bool):
            raise ConfigError("geometry_normalize_window 必须是布尔值")
        if not isinstance(self.geometry_require_admin, bool):
            raise ConfigError("geometry_require_admin 必须是布尔值")
        if self.ocr_python is not None:
            ocr_python = str(self.ocr_python).strip()
            if not ocr_python:
                self.ocr_python = None
            else:
                _validate_path_string(ocr_python, "ocr_python")
                self.ocr_python = ocr_python
        if not isinstance(self.max_publish_click_retries, int) or isinstance(self.max_publish_click_retries, bool):
            raise ConfigError("max_publish_click_retries 必须是整数")
        if not (0 <= self.max_publish_click_retries <= 2):
            raise ConfigError("max_publish_click_retries 必须在 0 到 2 之间")
        if not isinstance(self.retry_backoff_seconds, (int, float)) or isinstance(self.retry_backoff_seconds, bool):
            raise ConfigError("retry_backoff_seconds 必须是数字")
        if not (0.0 <= float(self.retry_backoff_seconds) <= 60.0):
            raise ConfigError("retry_backoff_seconds 必须在 0 到 60 秒之间")
        self.retry_backoff_seconds = float(self.retry_backoff_seconds)
        if not isinstance(self.max_prepare_attempts, int) or isinstance(self.max_prepare_attempts, bool):
            raise ConfigError("max_prepare_attempts 必须是整数")
        if not (1 <= self.max_prepare_attempts <= 3):
            raise ConfigError("max_prepare_attempts 必须在 1 到 3 之间")
        if not isinstance(self.geometry_long_press_ms, int) or isinstance(self.geometry_long_press_ms, bool):
            raise ConfigError("geometry_long_press_ms 必须是整数")
        if not (900 <= self.geometry_long_press_ms <= 5000):
            raise ConfigError("geometry_long_press_ms 必须在 900 到 5000 毫秒之间")
        if not isinstance(self.geometry_wait_after_click, (int, float)) or isinstance(self.geometry_wait_after_click, bool):
            raise ConfigError("geometry_wait_after_click 必须是数字")
        if not (0.2 <= float(self.geometry_wait_after_click) <= 30.0):
            raise ConfigError("geometry_wait_after_click 必须在 0.2 到 30 秒之间")
        self.geometry_wait_after_click = float(self.geometry_wait_after_click)
        offset = self.geometry_paste_fallback_offset
        if not isinstance(offset, (tuple, list)) or len(offset) != 2:
            raise ConfigError("geometry_paste_fallback_offset 必须是 [x, y] 两个整数")
        offset_x, offset_y = offset
        if any(not isinstance(item, int) or isinstance(item, bool) or not (0 <= item <= 500) for item in (offset_x, offset_y)):
            raise ConfigError("geometry_paste_fallback_offset 的坐标必须是 0 到 500 的整数")
        self.geometry_paste_fallback_offset = (int(offset_x), int(offset_y))
        if not isinstance(self.geometry_ocr_timeout, (int, float)) or isinstance(self.geometry_ocr_timeout, bool):
            raise ConfigError("geometry_ocr_timeout 必须是数字")
        if not (1.0 <= float(self.geometry_ocr_timeout) <= 120.0):
            raise ConfigError("geometry_ocr_timeout 必须在 1 到 120 秒之间")
        self.geometry_ocr_timeout = float(self.geometry_ocr_timeout)
        for name, value in (
            ("status_timeout", self.status_timeout),
            ("prepare_timeout", self.prepare_timeout),
            ("click_timeout", self.click_timeout),
            ("verify_timeout", self.verify_timeout),
            ("screenshot_timeout", self.screenshot_timeout),
        ):
            if not isinstance(value, (int, float)) or isinstance(value, bool) or not (0.1 <= value <= 600):
                raise ConfigError(f"{name} 必须是 0.1 到 600 之间的秒数")
        if not (1 <= int(self.max_text_length) <= MAX_TEXT_LENGTH):
            raise ConfigError(f"max_text_length 必须在 1 到 {MAX_TEXT_LENGTH} 之间")
        if not (0 <= int(self.max_images) <= MAX_ASSETS):
            raise ConfigError(f"max_images 必须在 0 到 {MAX_ASSETS} 之间")
