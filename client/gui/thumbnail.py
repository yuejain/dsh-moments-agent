"""Approval image preview and decoding."""

from __future__ import annotations

try:  # Pillow 仅用于图片预览，缺失时降级
    from PIL import Image, ImageTk

    PIL_AVAILABLE = True
    PIL_ERROR = ""
except Exception as _pillow_exc:  # pragma: no cover - 取决于运行环境
    Image = None  # type: ignore[assignment]
    ImageTk = None  # type: ignore[assignment]
    PIL_AVAILABLE = False
    PIL_ERROR = str(_pillow_exc)

import base64
import io
import tkinter as tk
from tkinter import ttk

from client.api_client import ApiError
from client.gui.widgets import shorten


class ThumbnailPreview:
    def _load_approval_thumbnails(self, approval_id: str) -> None:
        row = self._find_approval_row(approval_id)
        if row is None:
            return
        detail = row.get("detail") or {}
        assets = (detail.get("assets") if isinstance(detail, dict) else None) or []
        items = [asset for asset in assets if isinstance(asset, dict)][:6]
        if not items:
            self._clear_thumbnails("该审批没有图片素材。")
            return

        def work() -> list[dict[str, object]]:
            api = self._client()
            results: list[dict[str, object]] = []
            for asset in items:
                asset_id = str(asset.get("assetId") or "")
                record: dict[str, object] = {"asset": asset, "data": None, "mime": "", "error": ""}
                try:
                    data, mime = api.asset_raw(asset_id)
                except ApiError as exc:
                    record["error"] = exc.user_message()
                else:
                    record["data"] = data
                    record["mime"] = mime
                results.append(record)
            return results

        self._submit(
            "approval-assets",
            work,
            lambda result: self._render_thumbnails(result, approval_id),
            lambda exc: self._clear_thumbnails(f"图片加载失败：{shorten(self._user_error(exc), 80)}"),
            busy_message="正在加载图片预览…",
        )

    def _clear_thumbnails(self, message: str) -> None:
        for child in self.approval_thumbs.winfo_children():
            child.destroy()
        self._thumb_refs.clear()
        ttk.Label(self.approval_thumbs, text=message).pack(anchor="w")

    def _render_thumbnails(self, result: object, approval_id: str) -> None:
        if self.selected_approval_id != approval_id:
            return
        items = result if isinstance(result, list) else []
        for child in self.approval_thumbs.winfo_children():
            child.destroy()
        self._thumb_refs.clear()
        if not items:
            ttk.Label(self.approval_thumbs, text="该审批没有图片素材。").pack(anchor="w")
            return
        row = ttk.Frame(self.approval_thumbs)
        row.pack(anchor="w")
        for record in items:
            asset = record.get("asset") or {}
            data = record.get("data")
            mime = str(record.get("mime") or "")
            box = ttk.Frame(row, padding=3)
            box.pack(side="left", anchor="n")
            photo = self._make_photo(data, mime)
            if photo is not None:
                label = ttk.Label(box, image=photo)
                label.image = photo  # type: ignore[attr-defined]
                self._thumb_refs.append(photo)
                label.pack()
            else:
                hint = "图片预览不可用"
                if not PIL_AVAILABLE:
                    hint += "\n（未安装 Pillow）"
                if record.get("error"):
                    hint += "\n" + shorten(record.get("error"), 40)
                ttk.Label(box, text=hint, justify="center", width=18).pack()
            ttk.Label(
                box,
                text=f"{asset.get('width')}x{asset.get('height')}",
                justify="center",
            ).pack()
        if not PIL_AVAILABLE:
            ttk.Label(
                self.approval_thumbs,
                text="提示：当前 Python 没有 Pillow；PNG/GIF 用 Tk 内置解码，JPEG 会降级为文字占位。",
            ).pack(anchor="w", pady=(4, 0))

    def _make_photo(self, data: object, mime: str) -> object | None:
        if not isinstance(data, (bytes, bytearray)) or len(data) == 0:
            return None
        if PIL_AVAILABLE and Image is not None and ImageTk is not None:
            try:
                image = Image.open(io.BytesIO(bytes(data)))
                image.thumbnail((140, 140))
                return ImageTk.PhotoImage(image)
            except Exception:  # noqa: BLE001
                pass
        if mime in ("image/png", "image/gif", "image/ppm"):
            try:
                encoded = base64.b64encode(bytes(data)).decode("ascii")
                return tk.PhotoImage(data=encoded)
            except tk.TclError:
                return None
        return None
