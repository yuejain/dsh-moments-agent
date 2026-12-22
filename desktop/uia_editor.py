from __future__ import annotations

import time
from typing import Any, Sequence
from .config import ExecutorError, VISIBILITIES, VISIBILITY_LABELS, normalize_path
from .uia_controls import (
    _ADD_IMAGE_NAMES,
    _EDITOR_TEXT_CONTROL_TYPES,
    _IMAGE_LIST_CONTROL_TYPES,
    _MOMENTS_ENTRY_AUTO_IDS,
    _MOMENTS_ENTRY_NAMES,
    _PUBLISH_BUTTON_NAMES,
    _VISIBILITY_DONE_NAMES,
    _VISIBILITY_ENTRY_NAMES,
    _control_identity,
    _deadline,
    _remaining,
)
from .wechat_clipboard import _clear_clipboard, _send_ctrl_v, _set_clipboard_text


class UiaEditor:
    # -- 打开编辑器 -------------------------------------------------------
    def open_moments_editor(self, timeout: float | None = None) -> None:
        self._require_uia()
        status = self._require_ready(timeout)
        if not status.supported:
            raise ExecutorError(
                "CLIENT_VERSION_UNSUPPORTED",
                f"客户端版本 {status.version or '未知'} 未在已验证列表内，或 UI 控件树未验证，已停止操作",
            )
        deadline = _deadline(timeout if timeout is not None else self._config.prepare_timeout)
        main = self._main_window(timeout)
        entry = self._find_descendant(main, names=_MOMENTS_ENTRY_NAMES, auto_ids=_MOMENTS_ENTRY_AUTO_IDS)
        if entry is None:
            raise ExecutorError("WINDOW_NOT_FOUND", "未找到朋友圈入口控件，已停止操作")
        clicked = 0
        try:
            entry.click_input()
            clicked += 1
        except Exception as exc:
            raise ExecutorError("WINDOW_BLOCKED", "点击朋友圈入口失败（控件被遮挡或不可用）") from exc
        # 等朋友圈窗口出现，再点一次“发表”（最多一次，避免盲目连续点击）。
        moments_window = self._wait_window_by_title(("朋友圈", "发表", "Moments"), deadline)
        if moments_window is None:
            raise ExecutorError("WINDOW_NOT_FOUND", "未找到朋友圈窗口，已停止操作")
        publish_entry = self._find_descendant(moments_window, names=_PUBLISH_BUTTON_NAMES, control_types=("Button", "Text"))
        if publish_entry is None:
            raise ExecutorError("WINDOW_NOT_FOUND", "未找到“发表”入口控件，已停止操作")
        if clicked >= 2:  # 防御性保护：本流程最多两次入口点击
            raise ExecutorError("WINDOW_BLOCKED", "界面响应异常，已停止点击")
        try:
            publish_entry.click_input()
        except Exception as exc:
            raise ExecutorError("WINDOW_BLOCKED", "打开朋友圈编辑器失败（控件被遮挡或不可用）") from exc
        editor = self._wait_editor(deadline)
        if editor is None:
            raise ExecutorError("WINDOW_NOT_FOUND", "未找到朋友圈编辑窗口，已停止操作")
        self._editor = editor
        # 新一次编辑会话重置“已点击”标记；跨 attempt 不允许复用上一次的点击状态。
        self._submitted = False

    def _wait_window_by_title(self, titles: Sequence[str], deadline: float) -> Any | None:
        assert self._app is not None
        while _remaining(deadline) > 0:
            try:
                for window in self._app.windows():
                    try:
                        title = window.window_text()
                    except Exception:
                        continue
                    if any(hint in (title or "") for hint in titles):
                        return window
            except Exception:
                pass
            time.sleep(0.2)
        return None

    def _wait_editor(self, deadline: float) -> Any | None:
        while _remaining(deadline) > 0:
            try:
                assert self._app is not None
                for window in self._app.windows():
                    try:
                        if window.child_window(control_type="Edit").exists(timeout=0.2):
                            return window
                    except Exception:
                        continue
            except Exception:
                pass
            time.sleep(0.2)
        return None

    # -- 填写正文 ---------------------------------------------------------
    def fill_text(self, text: str, timeout: float | None = None) -> None:
        self._require_uia()
        control = self._find_in_editor((), (), _EDITOR_TEXT_CONTROL_TYPES)
        deadline = _deadline(timeout if timeout is not None else self._config.prepare_timeout)
        try:
            # 优先 ValuePattern；失败回退“点击 + 剪贴板粘贴”，剪贴板用完立即清空。
            try:
                control.set_edit_text(text)
            except Exception:
                control.click_input()
                if not _set_clipboard_text(text):
                    raise ExecutorError("DESKTOP_UNSUPPORTED", "无法写入剪贴板，不能回退粘贴正文")
                try:
                    _send_ctrl_v()
                finally:
                    _clear_clipboard()
        except ExecutorError:
            raise
        except Exception as exc:
            raise ExecutorError("WINDOW_NOT_FOUND", f"填写正文失败：{type(exc).__name__}") from exc
        if _remaining(deadline) <= 0:
            raise ExecutorError("WINDOW_BLOCKED", "填写正文超时，已停止操作")

    # -- 添加图片 ---------------------------------------------------------
    def add_images(self, asset_paths: Sequence[str], timeout: float | None = None) -> None:
        self._require_uia()
        deadline = _deadline(timeout if timeout is not None else self._config.prepare_timeout)
        for path in asset_paths:
            if _remaining(deadline) <= 0:
                raise ExecutorError("WINDOW_BLOCKED", "添加图片超时，已停止操作")
            self._add_one_image(path, deadline)

    def _add_one_image(self, path: str, deadline: float) -> None:
        if self._editor is None:
            raise ExecutorError("WINDOW_NOT_FOUND", "朋友圈编辑窗口未打开，已停止操作")
        try:
            add_button = self._find_descendant(
                self._editor, names=_ADD_IMAGE_NAMES, control_types=("Button", "Text", "ListItem")
            )
            if add_button is None:
                raise ExecutorError("WINDOW_NOT_FOUND", "未找到“图片”按钮，已停止操作")
            add_button.click_input()
            dialog = self._wait_file_dialog(deadline)
            if dialog is None:
                raise ExecutorError("WINDOW_NOT_FOUND", "文件选择对话框未出现，已停止操作")
            filename_edit = self._find_descendant(
                dialog, names=("文件名", "File name"), auto_ids=("1148", "1001"), control_types=("Edit", "ComboBox")
            )
            if filename_edit is None:
                # 一些版本的文件对话框可直接通过 UIA 的 Edit 输入路径。
                filename_edit = self._find_descendant(dialog, names=(), auto_ids=(), control_types=("Edit",))
            if filename_edit is None:
                raise ExecutorError("UPLOAD_FAILED", "无法定位文件对话框输入框，添加图片失败")
            filename_edit.set_edit_text(normalize_path(path))
            open_button = self._find_descendant(
                dialog, names=("打开", "Open"), auto_ids=("1",), control_types=("Button",)
            )
            if open_button is None:
                raise ExecutorError("UPLOAD_FAILED", "无法定位文件对话框“打开”按钮，添加图片失败")
            open_button.click_input()
            if not self._wait_image_loaded(deadline):
                raise ExecutorError("UPLOAD_FAILED", "图片未成功加入编辑器，已停止操作")
        except ExecutorError:
            raise
        except Exception as exc:
            raise ExecutorError("UPLOAD_FAILED", f"添加图片失败：{type(exc).__name__}") from exc

    def _wait_file_dialog(self, deadline: float) -> Any | None:
        assert self._app is not None
        while _remaining(deadline) > 0:
            try:
                for window in self._app.windows():
                    try:
                        if window.window_text() in ("打开", "Open") or window.class_name() == "#32770":
                            return window
                    except Exception:
                        continue
            except Exception:
                pass
            time.sleep(0.2)
        return None

    def _wait_image_loaded(self, deadline: float) -> bool:
        if self._editor is None:
            return False
        while _remaining(deadline) > 0:
            try:
                for control in self._editor.descendants(control_type="Image"):
                    if control.is_visible():
                        return True
            except Exception:
                pass
            time.sleep(0.2)
        return False

    # -- 读回 / 可见范围 --------------------------------------------------
    def read_back(self, timeout: float | None = None) -> tuple[str, int]:
        self._require_uia()
        control = self._find_in_editor((), (), _EDITOR_TEXT_CONTROL_TYPES)
        try:
            text = ""
            for getter in ("get_value", "window_text"):
                try:
                    value = getattr(control, getter)()
                    if isinstance(value, str):
                        text = value
                        break
                except Exception:
                    continue
            image_count = self._count_editor_images()
            return text, image_count
        except Exception as exc:
            raise ExecutorError("WINDOW_NOT_FOUND", f"读取编辑窗口内容失败：{type(exc).__name__}") from exc

    def _count_editor_images(self) -> int:
        if self._editor is None:
            return 0
        try:
            images: list[Any] = []
            for control_type in _IMAGE_LIST_CONTROL_TYPES:
                try:
                    lists = self._editor.descendants(control_type=control_type)
                except Exception:
                    continue
                for candidate in lists:
                    try:
                        images.extend(candidate.descendants(control_type="Image"))
                    except Exception:
                        continue
            if images:
                return len({_control_identity(item) for item in images})
            return len(self._editor.descendants(control_type="Image"))
        except Exception:
            return 0

    def set_visibility(self, visibility: str, timeout: float | None = None) -> None:
        self._require_uia()
        if visibility not in VISIBILITIES:
            raise ExecutorError("BAD_REQUEST", "未知的可见范围")
        if visibility == "PARTIAL":
            raise ExecutorError("DESKTOP_UNSUPPORTED", "当前实现不支持“部分可见”名单设置，已停止操作")
        self._configure_visibility(visibility, timeout)

    def _configure_visibility(self, visibility: str, timeout: float | None) -> None:
        if self._editor is None:
            raise ExecutorError("WINDOW_NOT_FOUND", "朋友圈编辑窗口未打开，已停止操作")
        deadline = _deadline(timeout if timeout is not None else self._config.prepare_timeout)
        try:
            entry = self._find_descendant(self._editor, names=_VISIBILITY_ENTRY_NAMES, control_types=("Button", "Text"))
            if entry is None:
                raise ExecutorError("WINDOW_NOT_FOUND", "未找到可见范围入口，已停止操作")
            entry.click_input()
            option = None
            for label in VISIBILITY_LABELS[visibility]:
                option = self._find_descendant(self._editor, names=(label,), control_types=("RadioButton", "ListItem", "Text"))
                if option is not None:
                    break
            if option is None:
                raise ExecutorError("WINDOW_NOT_FOUND", "未找到可见范围选项，已停止操作")
            option.click_input()
            done = self._find_descendant(self._editor, names=_VISIBILITY_DONE_NAMES, control_types=("Button",))
            if done is not None:
                done.click_input()
        except ExecutorError:
            raise
        except Exception as exc:
            raise ExecutorError("WINDOW_BLOCKED", f"设置可见范围失败：{type(exc).__name__}") from exc
        if _remaining(deadline) <= 0:
            raise ExecutorError("WINDOW_BLOCKED", "设置可见范围超时，已停止操作")
