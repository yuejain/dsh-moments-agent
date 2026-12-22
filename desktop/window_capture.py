from __future__ import annotations

import ctypes
import os
import struct
import time
import zlib
from typing import Iterable
from .config import ExecutorError, normalize_path
from .window_types import WindowInfo
from .window_win32 import (
    _BITMAPINFO,
    _BITMAPINFOHEADER,
    _DIB_RGB_COLORS,
    _ERROR_ACCESS_DENIED,
    _IS_WINDOWS,
    _PW_RENDERFULLCONTENT,
    _RECT,
    _SRCCOPY,
    _gdi32,
    _user32,
)


def capture_screen_rgb(
    left: int,
    top: int,
    width: int,
    height: int,
    *,
    timeout: float = 10.0,
) -> tuple[int, int, list[bytes]]:
    """从桌面屏幕捕获指定矩形，返回 ``(width, height, rgb_rows)``。

    与 PrintWindow 不同，屏幕捕获会包含独立的弹出窗口（右键菜单、朋友圈编辑器
    气泡等）。调用方必须保证目标窗口在前台且未被遮挡；失败抛 ExecutorError。
    """
    if not _IS_WINDOWS or _user32 is None or _gdi32 is None:  # pragma: no cover - 非 Windows
        raise ExecutorError("DESKTOP_UNSUPPORTED", "当前环境不支持屏幕捕获（非 Windows）")
    width = int(width)
    height = int(height)
    if width <= 0 or height <= 0:
        raise ExecutorError("WINDOW_BLOCKED", "屏幕捕获区域尺寸为 0，已停止操作")
    started = time.monotonic()
    screen_dc = _user32.GetDC(None)
    if not screen_dc:
        raise ExecutorError("WINDOW_NOT_FOUND", "无法获取屏幕设备上下文，屏幕捕获失败")
    memory_dc = 0
    bitmap = 0
    old_object = 0
    try:
        memory_dc = _gdi32.CreateCompatibleDC(screen_dc)
        if not memory_dc:
            raise ExecutorError("WINDOW_NOT_FOUND", "无法创建屏幕捕获缓冲区")
        bitmap = _gdi32.CreateCompatibleBitmap(screen_dc, width, height)
        if not bitmap:
            raise ExecutorError("WINDOW_NOT_FOUND", "无法创建屏幕捕获位图")
        old_object = _gdi32.SelectObject(memory_dc, bitmap)
        if not _gdi32.BitBlt(memory_dc, 0, 0, width, height, screen_dc, int(left), int(top), _SRCCOPY):
            raise ExecutorError("WINDOW_NOT_FOUND", "屏幕区域拷贝失败（窗口可能已被遮挡或移出屏幕）")

        buffer_size = width * height * 4
        raw = (ctypes.c_ubyte * buffer_size)()
        info = _BITMAPINFO()
        info.bmiHeader.biSize = ctypes.sizeof(_BITMAPINFOHEADER)
        info.bmiHeader.biWidth = width
        info.bmiHeader.biHeight = -height
        info.bmiHeader.biPlanes = 1
        info.bmiHeader.biBitCount = 32
        info.bmiHeader.biCompression = 0
        scanned = _gdi32.GetDIBits(
            memory_dc, bitmap, 0, height, ctypes.byref(raw), ctypes.byref(info), _DIB_RGB_COLORS
        )
        if scanned == 0:
            raise ExecutorError("WINDOW_NOT_FOUND", "读取屏幕像素失败")
        rows: list[bytes] = []
        for row_index in range(height):
            start = row_index * width * 4
            row = pixels[start : start + width * 4]
            rgb = bytearray(width * 3)
            rgb[0::3] = row[2::4]
            rgb[1::3] = row[1::4]
            rgb[2::3] = row[0::4]
            rows.append(bytes(rgb))
        if time.monotonic() - started > timeout:
            raise ExecutorError("WINDOW_NOT_FOUND", "屏幕捕获超时，已停止操作")
        return width, height, rows
    finally:
        try:
            if old_object:
                _gdi32.SelectObject(memory_dc, old_object)
            if bitmap:
                _gdi32.DeleteObject(bitmap)
            if memory_dc:
                _gdi32.DeleteDC(memory_dc)
            _user32.ReleaseDC(None, screen_dc)
        except OSError:  # pragma: no cover
            pass


class WindowCapture:
    # -- 截图 -------------------------------------------------------------
    def capture_window_rgb(
        self, hwnd: int, *, timeout: float = 10.0
    ) -> tuple[int, int, list[bytes]]:
        """用 PrintWindow + GetDIBits 截取窗口，返回 ``(width, height, rgb_rows)``。

        - ``rgb_rows`` 是自上而下的 RGB 行，每行 ``width * 3`` 字节；
        - 纯 Python 标准库（ctypes + GDI），不依赖 Pillow；
        - 失败抛 ``ExecutorError``，不返回伪造画面。
        """
        started = time.monotonic()
        if not _IS_WINDOWS or _user32 is None or _gdi32 is None:
            raise ExecutorError("DESKTOP_UNSUPPORTED", "当前环境不支持窗口截图（非 Windows）")
        if timeout <= 0 or time.monotonic() - started > timeout:
            raise ExecutorError("WINDOW_NOT_FOUND", "截图超时，已停止操作")
        rect = _RECT()
        if not _user32.GetWindowRect(hwnd, ctypes.byref(rect)):  # type: ignore[union-attr]
            raise ExecutorError("WINDOW_NOT_FOUND", "无法读取微信窗口位置，截图失败")
        width = max(0, rect.right - rect.left)
        height = max(0, rect.bottom - rect.top)
        if width <= 0 or height <= 0:
            raise ExecutorError("WINDOW_BLOCKED", "微信窗口尺寸为 0（可能已最小化），截图失败")

        window_dc = _user32.GetWindowDC(hwnd)  # type: ignore[union-attr]
        if not window_dc:
            raise ExecutorError("WINDOW_NOT_FOUND", "无法获取微信窗口设备上下文，截图失败")
        memory_dc = 0
        bitmap = 0
        old_object = 0
        try:
            memory_dc = _gdi32.CreateCompatibleDC(window_dc)  # type: ignore[union-attr]
            if not memory_dc:
                raise ExecutorError("WINDOW_NOT_FOUND", "无法创建截图缓冲区")
            bitmap = _gdi32.CreateCompatibleBitmap(window_dc, width, height)  # type: ignore[union-attr]
            if not bitmap:
                raise ExecutorError("WINDOW_NOT_FOUND", "无法创建截图位图")
            old_object = _gdi32.SelectObject(memory_dc, bitmap)  # type: ignore[union-attr]
            printed = bool(_user32.PrintWindow(hwnd, memory_dc, _PW_RENDERFULLCONTENT))  # type: ignore[union-attr]
            if not printed:
                printed = bool(_user32.PrintWindow(hwnd, memory_dc, 0))  # type: ignore[union-attr]
            if not printed:
                if ctypes.get_last_error() == _ERROR_ACCESS_DENIED:
                    raise ExecutorError("PRIVILEGE_REQUIRED", "PrintWindow 被 Windows 拒绝访问，请以管理员权限运行整个客户端")
                raise ExecutorError("WINDOW_BLOCKED", "PrintWindow 截图失败，未回退到桌面截图")

            buffer_size = width * height * 4
            raw = (ctypes.c_ubyte * buffer_size)()
            info = _BITMAPINFO()
            info.bmiHeader.biSize = ctypes.sizeof(_BITMAPINFOHEADER)
            info.bmiHeader.biWidth = width
            info.bmiHeader.biHeight = -height  # 负数表示自上而下
            info.bmiHeader.biPlanes = 1
            info.bmiHeader.biBitCount = 32
            info.bmiHeader.biCompression = 0
            scanned = _gdi32.GetDIBits(  # type: ignore[union-attr]
                memory_dc, bitmap, 0, height, ctypes.byref(raw), ctypes.byref(info), _DIB_RGB_COLORS
            )
            if scanned == 0:
                raise ExecutorError("WINDOW_NOT_FOUND", "读取窗口像素失败")
            pixels = bytes(raw)
            rows: list[bytes] = []
            for row_index in range(height):
                start = row_index * width * 4
                row = pixels[start : start + width * 4]
                rgb = bytearray(width * 3)
                rgb[0::3] = row[2::4]
                rgb[1::3] = row[1::4]
                rgb[2::3] = row[0::4]
                rows.append(bytes(rgb))
            if time.monotonic() - started > timeout:
                raise ExecutorError("WINDOW_NOT_FOUND", "截图超时，已停止操作")
            return width, height, rows
        finally:
            try:
                if old_object:
                    _gdi32.SelectObject(memory_dc, old_object)  # type: ignore[union-attr]
                if bitmap:
                    _gdi32.DeleteObject(bitmap)  # type: ignore[union-attr]
                if memory_dc:
                    _gdi32.DeleteDC(memory_dc)  # type: ignore[union-attr]
                _user32.ReleaseDC(hwnd, window_dc)  # type: ignore[union-attr]
            except OSError:  # pragma: no cover
                pass

    def capture_window_png(self, hwnd: int, dest_path: str, *, timeout: float = 10.0) -> str:
        """用 PrintWindow 截取窗口并编码为 PNG；复用 ``capture_window_rgb``。"""
        target = normalize_path(dest_path)
        width, height, rows = self.capture_window_rgb(hwnd, timeout=timeout)
        png = encode_png_rgb(width, height, rows)
        parent = os.path.dirname(target)
        try:
            if parent:
                os.makedirs(parent, exist_ok=True)
            with open(target, "wb") as handle:
                handle.write(png)
        except OSError as exc:
            raise ExecutorError("INTERNAL_ERROR", f"写入截图失败：{exc}") from exc
        if not os.path.isfile(target):
            raise ExecutorError("INTERNAL_ERROR", "截图文件未生成")
        return target

    def capture_screen_rgb(
        self,
        window: WindowInfo,
        *,
        timeout: float = 10.0,
    ) -> tuple[int, int, list[bytes]]:
        """捕获窗口在屏幕上的矩形区域（物理像素，包含独立弹出窗口）。"""
        if window is None or window.rect is None:
            raise ExecutorError("WINDOW_NOT_FOUND", "微信窗口未定位，无法屏幕捕获")
        left, top, right, bottom = window.rect
        return capture_screen_rgb(left, top, right - left, bottom - top, timeout=timeout)

    def capture_screen_png(self, window: WindowInfo, dest_path: str, *, timeout: float = 10.0) -> str:
        """屏幕捕获窗口区域并编码为 PNG。"""
        target = normalize_path(dest_path)
        width, height, rows = self.capture_screen_rgb(window, timeout=timeout)
        png = encode_png_rgb(width, height, rows)
        parent = os.path.dirname(target)
        try:
            if parent:
                os.makedirs(parent, exist_ok=True)
            with open(target, "wb") as handle:
                handle.write(png)
        except OSError as exc:
            raise ExecutorError("INTERNAL_ERROR", f"写入截图失败：{exc}") from exc
        if not os.path.isfile(target):
            raise ExecutorError("INTERNAL_ERROR", "截图文件未生成")
        return target


def _png_chunk(tag: bytes, data: bytes) -> bytes:
    return struct.pack(">I", len(data)) + tag + data + struct.pack(">I", zlib.crc32(tag + data) & 0xFFFFFFFF)


def encode_png_rgb(width: int, height: int, rows: Iterable[bytes], *, compression: int = 6) -> bytes:
    """把 RGB 行数据编码为 PNG；不依赖 Pillow。"""
    if width <= 0 or height <= 0:
        raise ValueError("PNG 尺寸必须为正数")
    raw = bytearray()
    count = 0
    for row in rows:
        if len(row) != width * 3:
            raise ValueError("RGB 行长度与宽度不匹配")
        raw.append(0)  # 过滤类型 0（None）
        raw.extend(row)
        count += 1
    if count != height:
        raise ValueError("RGB 行数与高度不匹配")
    header = struct.pack(">IIBBBBB", width, height, 8, 2, 0, 0, 0)
    return (
        b"\x89PNG\r\n\x1a\n"
        + _png_chunk(b"IHDR", header)
        + _png_chunk(b"IDAT", zlib.compress(raw, compression))
        + _png_chunk(b"IEND", b"")
    )


def solid_png(width: int = 2, height: int = 2, color: tuple[int, int, int] = (255, 255, 255)) -> bytes:
    """生成纯色 PNG，用于 Fake 驱动与测试（不访问屏幕）。"""
    row = bytes(color) * width
    return encode_png_rgb(width, height, [row for _ in range(height)])
