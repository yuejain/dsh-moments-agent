"""Lifecycle and configuration of the desktop executor embedded in the client."""
import logging
import os
import sys
import threading
from pathlib import Path


class EmbeddedExecutor:
    """执行器使用客户端进程内的线程，保留现有回环 HTTP 协议。"""

    def __init__(self, config, *, driver=None):
        from desktop.server import configure_logging, create_server, resolve_runtime_token

        self.logger = configure_logging(config.log_file, logger=logging.getLogger("dsh_moments.desktop.embedded"))
        try:
            token = resolve_runtime_token(config, logger=self.logger)
            self.server, self.app = create_server(config, driver=driver, token=token, logger=self.logger)
        except BaseException:
            self._close_logs()
            raise
        self.thread = threading.Thread(
            target=self.server.serve_forever, kwargs={"poll_interval": 0.2},
            name="embedded-desktop-executor", daemon=True,
        )
        try:
            self.thread.start()
        except BaseException:
            self.server.server_close()
            self._close_logs()
            raise

    def _close_logs(self):
        for handler in list(self.logger.handlers):
            self.logger.removeHandler(handler)
            handler.close()

    def close(self):
        self.app.request_shutdown()
        self.thread.join(timeout=5)
        self.server.server_close()
        self._close_logs()


def executor_input_mode(config):
    if getattr(config, 'geometry_quiet_mode', False):
        return 'quiet'
    return 'background' if config.geometry_background_input else 'foreground'


def build_executor_config(args):
    from desktop.config import DEFAULT_SUPPORTED_VERSIONS, QUIET_SUPPORTED_VERSIONS, ExecutorConfig
    from desktop.ocr import default_ocr_python

    data_dir = Path(args.data_dir).resolve()
    account = args.expected_account or os.environ.get("DSH_MOMENTS_EXPECTED_ACCOUNT", "")
    account_file = data_dir / "desktop-account.txt"
    if not account and account_file.is_file():
        account = account_file.read_text(encoding="utf-8-sig").strip()
    quiet = getattr(args, 'quiet_background', False)
    config = ExecutorConfig(
        port=args.executor_port, driver="geometry",
        geometry_background_input=getattr(args, "background_input", False) or quiet,
        geometry_quiet_mode=quiet,
        supported_versions=QUIET_SUPPORTED_VERSIONS if quiet else DEFAULT_SUPPORTED_VERSIONS,
        token_file=str(data_dir / "desktop-token.txt"),
        screenshot_dir=str(data_dir / "desktop" / "screenshots"),
        asset_roots=(str(data_dir / "assets"),),
        log_file=str(data_dir / "desktop" / "executor.log"),
        expected_account_id=account.strip() or None,
        trusted_account_source=getattr(args, "trusted_account_source", "local"),
        assumed_client_version=None if quiet else args.client_version,
        ocr_python=default_ocr_python() or sys.executable,
        mode="APPROVAL_REQUIRED" if args.allow_publish else "PREPARE_ONLY",
        allow_publish=args.allow_publish, geometry_allow_publish=args.allow_publish,
    )
    config.validate()
    return config
