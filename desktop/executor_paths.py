from __future__ import annotations

import locale
import logging
import os
import secrets
import stat
import subprocess
from pathlib import Path
from typing import Iterable
from .executor_protocol import (
    ConfigError,
    ID_PATTERN,
    MAX_ID_LENGTH,
    MAX_PATH_LENGTH,
    PathGuardError,
    TOKEN_MIN_LENGTH,
)


def validate_token(token: str) -> str:
    """token 至少 32 个字符；缺失/过短一律拒绝（不回显内容）。"""
    if not isinstance(token, str):
        raise ConfigError("token 必须是字符串")
    value = token.strip()
    if len(value) < TOKEN_MIN_LENGTH:
        raise ConfigError(f"token 长度不足 {TOKEN_MIN_LENGTH} 个字符，拒绝启动")
    if any(ch.isspace() for ch in value):
        raise ConfigError("token 不允许包含空白字符")
    return value


def _validate_path_string(value: str, name: str) -> None:
    if not isinstance(value, str) or not value.strip():
        raise ConfigError(f"{name} 不能为空")
    if len(value) > MAX_PATH_LENGTH:
        raise ConfigError(f"{name} 过长（最多 {MAX_PATH_LENGTH} 字符）")
    if "\x00" in value:
        raise ConfigError(f"{name} 包含非法空字符")
    if _has_alternate_data_stream(value):
        raise ConfigError(f"{name} 不允许包含 NTFS 备用数据流（ADS）")


def _has_alternate_data_stream(path: str) -> bool:
    """检测 Windows 备用数据流语法（如 ``C:\\a\\b:evil``）。"""
    if os.name != "nt":
        return False
    drive, rest = os.path.splitdrive(path)
    if not drive:
        return False
    return ":" in rest


def normalize_path(path: str) -> str:
    """把路径规范化为绝对路径；不解析符号链接（解析会掩盖越界目标）。"""
    if not isinstance(path, str):
        raise PathGuardError("路径必须是字符串")
    if not path.strip():
        raise PathGuardError("路径不能为空")
    if len(path) > MAX_PATH_LENGTH:
        raise PathGuardError(f"路径过长（最多 {MAX_PATH_LENGTH} 字符）")
    if "\x00" in path:
        raise PathGuardError("路径包含非法空字符")
    if _has_alternate_data_stream(path):
        raise PathGuardError("路径包含不允许的 NTFS 备用数据流")
    try:
        return os.path.abspath(os.path.normpath(path))
    except (OSError, ValueError) as exc:  # pragma: no cover - 极端平台差异
        raise PathGuardError(f"路径无法规范化：{exc}") from exc


def _normcase(path: str) -> str:
    return os.path.normcase(os.path.abspath(path))


def is_within(root: str, candidate: str) -> bool:
    """candidate 是否位于 root 内部（含 root 本身），Windows 下大小写不敏感。"""
    try:
        root_n = _normcase(normalize_path(root))
        cand_n = _normcase(normalize_path(candidate))
    except PathGuardError:
        return False
    if cand_n == root_n:
        return True
    try:
        return os.path.commonpath([root_n, cand_n]) == root_n
    except ValueError:  # 不同驱动器
        return False


def _exists(path: str) -> bool:
    try:
        os.lstat(path)
        return True
    except OSError:
        return False


def _is_reparse_point(path: str) -> bool:
    """符号链接 / 目录联接 / 其他重解析点一律视为不安全。"""
    try:
        os.lstat(path)
    except OSError:
        return False
    if os.path.islink(path):
        return True
    if os.name != "nt":
        return False
    try:
        attrs = getattr(os.lstat(path), "st_file_attributes", 0)
    except OSError:
        return False
    reparse_flag = getattr(stat, "FILE_ATTRIBUTE_REPARSE_POINT", 0x400)
    return bool(attrs & reparse_flag)


def assert_no_reparse_chain(root: str, candidate: str) -> None:
    """从 root 到 candidate 逐层检查重解析点；存在即拒绝。"""
    root_abs = normalize_path(root)
    target = normalize_path(candidate)
    if not is_within(root_abs, target):
        raise PathGuardError("路径越界：不在允许的根目录内")
    current = target
    while True:
        if _is_reparse_point(current):
            raise PathGuardError("拒绝访问符号链接/重解析点路径")
        if _normcase(current) == _normcase(root_abs):
            return
        parent = os.path.dirname(current)
        if parent == current:  # 到达根仍未遇到配置根目录，说明不在其内
            raise PathGuardError("路径越界：不在允许的根目录内")
        current = parent


def resolve_under(
    roots: Iterable[str],
    candidate: str,
    *,
    must_exist_file: bool = False,
    must_exist_dir: bool = False,
) -> str:
    """把 candidate 解析到某个允许根目录内部，并做存在性/类型/重解析点校验。

    返回绝对路径；任何越界或非法对象抛 PathGuardError。
    """
    roots = tuple(roots)
    if not roots:
        raise PathGuardError("未配置任何允许的根目录")
    target = normalize_path(candidate)
    matched: str | None = None
    for root in roots:
        try:
            if is_within(root, target):
                matched = normalize_path(root)
                break
        except PathGuardError:
            continue
    if matched is None:
        raise PathGuardError("路径越界：不在允许的根目录内")
    if not _exists(matched):
        # A first-run root may itself need several new directories.
        assert_no_reparse_chain(Path(matched).anchor, matched)
    assert_no_reparse_chain(matched, target)
    if must_exist_file and not os.path.isfile(target):
        raise PathGuardError("目标文件不存在或不是普通文件")
    if must_exist_dir and not os.path.isdir(target):
        raise PathGuardError("目标目录不存在")
    return target


def ensure_directory_under(roots: Iterable[str], candidate: str) -> str:
    """在允许的根目录内创建目录（含父目录）；返回绝对路径。"""
    roots = tuple(roots)
    target = resolve_under(roots, candidate)
    try:
        os.makedirs(target, exist_ok=True)
    except OSError as exc:
        raise PathGuardError(f"无法创建目录：{exc}") from exc
    return resolve_under(roots, target, must_exist_dir=True)


def safe_filename_component(value: str, *, name: str = "attemptId") -> str:
    """校验并返回可安全用于文件名的标识符。"""
    if not isinstance(value, str) or not ID_PATTERN.match(value):
        raise PathGuardError(f"{name} 不合法（只允许字母、数字、._:-，最长 {MAX_ID_LENGTH}）")
    return value


def _current_user_principal() -> str | None:
    """返回 ``DOMAIN\\user`` 形式的当前用户，用于 icacls 授权。"""
    try:
        result = subprocess.run(
            ["whoami"],
            capture_output=True,
            text=True,
            encoding=locale.getencoding(), errors="replace",
            timeout=5,
            check=False,
        )
        value = (result.stdout or "").strip().splitlines()
        if value and value[0]:
            return value[0].strip()
    except (OSError, subprocess.SubprocessError):
        pass
    return os.environ.get("USERNAME") or None


def restrict_file_permissions(path: str, *, logger: logging.Logger | None = None) -> None:
    """把文件权限限制为当前用户：Windows 用 icacls，其他平台用 chmod。

    失败只记录日志，不阻断启动（协议要求“失败仅记录不阻断”）。
    """
    log = logger or logging.getLogger(__name__)
    try:
        os.chmod(path, 0o600)
    except OSError as exc:
        log.warning("无法通过 os.chmod 收紧文件权限：%s", exc)
    if os.name != "nt":
        return
    principal = _current_user_principal()
    if not principal:
        log.warning("无法确定当前 Windows 用户，跳过 icacls 权限收紧")
        return
    try:
        result = subprocess.run(
            ["icacls", path, "/inheritance:r", "/grant:r", f"{principal}:F"],
            capture_output=True,
            text=True,
            encoding=locale.getencoding(), errors="replace",
            timeout=10,
            check=False,
        )
        if result.returncode != 0:
            log.warning("icacls 收紧权限失败（returncode=%s），继续启动", result.returncode)
    except (OSError, subprocess.SubprocessError) as exc:
        log.warning("调用 icacls 失败（%s），继续启动", exc)


def read_token_file(path: str) -> str:
    try:
        raw = Path(path).read_text(encoding="utf-8-sig")
    except OSError as exc:
        raise ConfigError(f"无法读取 token 文件：{exc}") from exc
    return validate_token(raw)


def write_token_file(path: str, token: str, *, logger: logging.Logger | None = None) -> None:
    target = Path(path)
    try:
        target.parent.mkdir(parents=True, exist_ok=True)
        target.write_text(token + "\n", encoding="utf-8")
    except OSError as exc:
        raise ConfigError(f"无法写入 token 文件：{exc}") from exc
    restrict_file_permissions(str(target), logger=logger)


def load_or_create_token(
    token_file: str | None,
    *,
    env_token: str | None = None,
    logger: logging.Logger | None = None,
) -> str:
    """读取或生成 token。

    优先级：已存在的 token 文件 > 环境变量 > 生成并写入 token 文件。
    若显式给了 token_file 且文件不存在，则自动生成写入（协议要求）。
    """
    log = logger or logging.getLogger(__name__)
    if token_file and os.path.exists(token_file):
        return read_token_file(token_file)
    if env_token:
        return validate_token(env_token)
    if not token_file:
        raise ConfigError("未提供 token 文件，也没有 DSH_MOMENTS_DESKTOP_TOKEN 环境变量")
    token = secrets.token_hex(32)  # 32 字节随机数 -> 64 位十六进制
    write_token_file(token_file, token, logger=log)
    log.info("已自动生成桌面执行器 token 文件（内容不写入日志）")
    return token
