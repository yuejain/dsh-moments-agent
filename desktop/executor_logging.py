from __future__ import annotations

import logging
import os
import sys


_LOGGER = logging.getLogger("dsh_moments.desktop.server")


def configure_logging(log_file: str | None, *, level: int = logging.INFO, logger: logging.Logger | None = None) -> logging.Logger:
    """配置执行器日志；token 与正文不会写入日志。"""
    target = logger or _LOGGER
    target.setLevel(level)
    target.handlers.clear()
    formatter = logging.Formatter(
        fmt="%(asctime)s %(levelname)s %(name)s %(message)s",
        datefmt="%Y-%m-%dT%H:%M:%S",
    )
    stream = logging.StreamHandler(sys.stderr)
    stream.setFormatter(formatter)
    stream.setLevel(level)
    target.addHandler(stream)
    if log_file:
        try:
            parent = os.path.dirname(os.path.abspath(log_file))
            if parent:
                os.makedirs(parent, exist_ok=True)
            file_handler = logging.FileHandler(log_file, encoding="utf-8")
            file_handler.setFormatter(formatter)
            file_handler.setLevel(level)
            target.addHandler(file_handler)
        except OSError as exc:
            target.warning("无法打开日志文件（%s），仅输出到 stderr", type(exc).__name__)
    return target
