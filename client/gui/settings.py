from __future__ import annotations

import tkinter as tk
from pathlib import Path
from tkinter import filedialog, messagebox, ttk

from client.config import (
    ClientSettings,
    ConfigError,
    PROJECT_ROOT,
    load_settings,
    masked_settings,
    save_settings,
    token_file_state,
)
from client.gui.widgets import (
    KILL_SWITCH_WARNING,
    adapter_status_text,
    local_time,
    make_text_area,
    pretty_json,
    set_text,
    shorten,
)


class SettingsView:
    def _build_settings_tab(self) -> None:
        tab = ttk.Frame(self.notebook, padding=8)
        self.notebook.add(tab, text="设置")
        self.settings_tab = tab
        tab.columnconfigure(0, weight=1)
        tab.columnconfigure(1, weight=1)
        tab.rowconfigure(0, weight=1)

        left = ttk.Frame(tab)
        left.grid(row=0, column=0, sticky="nsew", padx=(0, 6))
        right = ttk.Frame(tab)
        right.grid(row=0, column=1, sticky="nsew", padx=(6, 0))
        right.rowconfigure(0, weight=1)
        right.rowconfigure(1, weight=1)
        right.columnconfigure(0, weight=1)

        conn = ttk.LabelFrame(left, text="连接设置（令牌只从文件读取，不写入配置）", padding=8)
        conn.pack(fill="x")
        conn.columnconfigure(1, weight=1)
        ttk.Label(conn, text="管理 API 地址：").grid(row=0, column=0, sticky="e", padx=(0, 4), pady=3)
        self.settings_base_var = tk.StringVar(value=self.settings.base_url)
        ttk.Entry(conn, textvariable=self.settings_base_var).grid(row=0, column=1, columnspan=2, sticky="ew", pady=3)
        ttk.Label(conn, text="令牌文件：").grid(row=1, column=0, sticky="e", padx=(0, 4), pady=3)
        self.settings_token_var = tk.StringVar(value=str(self.settings.token_file))
        ttk.Entry(conn, textvariable=self.settings_token_var).grid(row=1, column=1, sticky="ew", pady=3)
        ttk.Button(conn, text="浏览…", command=self._browse_token_file).grid(row=1, column=2, padx=(4, 0), pady=3)
        button_row = ttk.Frame(conn)
        button_row.grid(row=2, column=0, columnspan=3, sticky="w", pady=(6, 0))
        self.settings_save_btn = ttk.Button(button_row, text="保存配置", command=self._save_client_settings)
        self.settings_save_btn.pack(side="left")
        self.settings_test_btn = ttk.Button(button_row, text="测试连接", command=self._test_connection)
        self.settings_test_btn.pack(side="left", padx=(6, 0))
        ttk.Button(button_row, text="打开数据目录", command=self._open_data_dir).pack(side="left", padx=(6, 0))

        status = ttk.LabelFrame(left, text="本地状态（不含令牌内容）", padding=8)
        status.pack(fill="x", pady=(8, 0))
        self.token_state_var = tk.StringVar(value="")
        self.data_dir_var = tk.StringVar(value="")
        self.config_path_var = tk.StringVar(value="")
        ttk.Label(status, textvariable=self.token_state_var, wraplength=520, justify="left").pack(anchor="w")
        ttk.Label(status, textvariable=self.data_dir_var, wraplength=520, justify="left").pack(anchor="w", pady=(3, 0))
        ttk.Label(status, textvariable=self.config_path_var, wraplength=520, justify="left").pack(anchor="w", pady=(3, 0))

        controls = ttk.LabelFrame(left, text="所有者控制（均需二次确认）", padding=8)
        controls.pack(fill="x", pady=(8, 0))
        self.control_buttons: list[ttk.Button] = []
        for text, action in (
            ("暂停", "pause"),
            ("恢复", "resume"),
            ("启用 Kill Switch", "kill"),
            ("解除 Kill Switch", "unkill"),
        ):
            button = ttk.Button(controls, text=text, command=lambda a=action: self._control_action(a))
            button.pack(side="left", padx=(0, 6))
            self.control_buttons.append(button)
        ttk.Label(
            controls,
            text=KILL_SWITCH_WARNING,
            wraplength=520,
            justify="left",
        ).pack(anchor="w", pady=(6, 0))

        readonly = ttk.LabelFrame(right, text="脱敏配置摘要（/api/config，只读）", padding=6)
        readonly.grid(row=0, column=0, sticky="nsew")
        readonly.rowconfigure(1, weight=1)
        readonly.columnconfigure(0, weight=1)
        read_top = ttk.Frame(readonly)
        read_top.grid(row=0, column=0, sticky="ew")
        ttk.Button(read_top, text="刷新只读信息", command=self._load_settings_info).pack(side="left")
        read_body, self.config_text = make_text_area(readonly, height=10)
        read_body.grid(row=1, column=0, sticky="nsew", pady=(6, 0))
        set_text(self.config_text, "尚未加载。点击“刷新只读信息”。")

        persona = ttk.LabelFrame(right, text="人格只读预览（/api/persona）", padding=6)
        persona.grid(row=1, column=0, sticky="nsew", pady=(8, 0))
        persona.rowconfigure(1, weight=1)
        persona.columnconfigure(0, weight=1)
        persona_top = ttk.Frame(persona)
        persona_top.grid(row=0, column=0, sticky="ew")
        ttk.Button(persona_top, text="人格 SOUL", command=lambda: self._show_persona("soul")).pack(side="left")
        ttk.Button(persona_top, text="视觉风格", command=lambda: self._show_persona("visualStyle")).pack(
            side="left", padx=(6, 0)
        )
        persona_body, self.persona_text = make_text_area(persona, height=10)
        persona_body.grid(row=1, column=0, sticky="nsew", pady=(6, 0))
        set_text(self.persona_text, "尚未加载。点击“刷新只读信息”。")

        self._refresh_settings_display()

    def _refresh_settings_display(self) -> None:
        exists, message = token_file_state(self.settings)
        self.token_state_var.set(f"令牌文件：{message}")
        self.data_dir_var.set(f"数据目录：{self.settings.data_dir}")
        self.config_path_var.set(f"客户端配置文件：{self.config_path}")
        self.settings_base_var.set(self.settings.base_url)
        self.settings_token_var.set(str(self.settings.token_file))
        self._settings_loaded = False

    def _browse_token_file(self) -> None:
        initial = Path(self.settings_token_file).parent
        path = filedialog.askopenfilename(
            title="选择管理令牌文件",
            initialdir=str(initial) if initial.exists() else str(Path.home()),
            filetypes=[("令牌文件", "*.txt"), ("所有文件", "*.*")],
        )
        if path:
            self.settings_token_var.set(path)

    def _save_client_settings(self) -> None:
        base_url = self.settings_base_var.get().strip()
        token_file_text = self.settings_token_var.get().strip()
        if token_file_text == "":
            messagebox.showwarning("令牌文件路径为空", "请填写管理令牌文件路径（默认 <项目>/data/admin-token.txt）。")
            return
        token_file = Path(token_file_text).expanduser()
        if not token_file.is_absolute():
            token_file = (PROJECT_ROOT / token_file).resolve()
        new_settings = ClientSettings(
            base_url=base_url,
            token_file=token_file,
            data_dir=self.settings.data_dir,
            config_path=self.config_path,
        )
        try:
            save_settings(new_settings, self.config_path)
        except ConfigError as exc:
            messagebox.showerror("保存失败", str(exc))
            return
        except Exception as exc:  # noqa: BLE001
            messagebox.showerror("保存失败", f"无法保存客户端配置：{exc}")
            return
        self.settings = load_settings(self.config_path)
        self.api = None
        self._refresh_settings_display()
        self.set_status(f"客户端配置已保存：{self.config_path}")
        messagebox.showinfo(
            "已保存",
            f"客户端配置已保存到：\n{self.config_path}\n\n"
            "配置中不包含管理令牌；令牌只从令牌文件读取。\n"
            "点击“测试连接”或“刷新”验证连接。",
        )
        self.refresh_overview()

    def _test_connection(self) -> None:
        self._submit(
            "test-connection",
            lambda: self._client().health(),
            self._on_test_connection_success,
            lambda exc: self._action_failed("测试连接", exc),
            busy_widgets=[self.settings_test_btn],
            busy_message="正在测试连接…",
        )

    def _on_test_connection_success(self, health: object) -> None:
        data = health if isinstance(health, dict) else {}
        lines = [
            f"插件：{data.get('plugin', '—')} v{data.get('version', '—')}",
            f"数据库：{data.get('database', '—')}",
            f"LLM：{adapter_status_text((data.get('llm') or {}).get('status'))}",
            f"发布模式：{data.get('publishMode', '—')}",
            f"调度：{'启用' if data.get('scheduleEnabled') else '关闭'}",
            f"检查时间：{local_time(data.get('checkedAt'))}",
        ]
        self.set_status("连接正常")
        messagebox.showinfo("连接成功", "\n".join(lines))

    def _load_settings_info(self) -> None:
        def work() -> dict[str, object]:
            api = self._client()
            return {"config": api.config_summary(), "persona": api.persona()}

        self._submit(
            "settings-info",
            work,
            self._on_settings_info_success,
            self._on_settings_info_error,
            busy_message="正在读取脱敏配置与人格预览…",
        )

    def _on_settings_info_success(self, data: object) -> None:
        payload = data if isinstance(data, dict) else {}
        config = payload.get("config")
        persona = payload.get("persona")
        self.config_data = config if isinstance(config, dict) else {}
        self.persona_data = persona if isinstance(persona, dict) else {}
        self._settings_loaded = True
        masked = masked_settings(self.settings)
        lines = ["客户端本地设置（脱敏）：", pretty_json(masked), "", "插件配置摘要（GET /api/config）：", pretty_json(self.config_data)]
        set_text(self.config_text, "\n".join(lines))
        self._show_persona("soul")
        self.set_status("已加载脱敏配置与人格预览")

    def _on_settings_info_error(self, exc: object) -> None:
        message = self._user_error(exc)
        set_text(self.config_text, f"读取配置摘要失败：\n\n{message}")
        set_text(self.persona_text, f"读取人格预览失败：\n\n{message}")
        self.set_status(f"读取设置信息失败：{shorten(message, 120)}")

    def _show_persona(self, key: str) -> None:
        if not self.persona_data:
            set_text(self.persona_text, "尚未加载人格预览。请点击“刷新只读信息”。")
            return
        title = "人格 SOUL（只读）" if key == "soul" else "视觉风格 VISUAL_STYLE（只读）"
        content = self.persona_data.get(key) or "（空）"
        source = self.persona_data.get("source") or "—"
        loaded_at = local_time(self.persona_data.get("loadedAt"))
        set_text(
            self.persona_text,
            f"{title}\n来源：{source}\n加载时间：{loaded_at}\n\n{content}",
        )

    def _control_action(self, action: str) -> None:
        labels = {
            "pause": ("暂停系统", "暂停后不会创建新任务，也不会开始新的 GUI 发表。"),
            "resume": ("恢复系统", "恢复后按配置继续运行；若 Kill Switch 开启，仍需单独解除。"),
            "kill": ("启用 Kill Switch", KILL_SWITCH_WARNING),
            "unkill": ("解除 Kill Switch", "解除后系统恢复接受创作/准备/发表请求（仍受审批与发布模式约束）。"),
        }
        label, description = labels[action]
        if not messagebox.askyesno(
            f"二次确认：{label}",
            f"{description}\n\n确认执行“{label}”？该操作会写入审计。",
            icon="warning",
        ):
            return

        def work() -> dict[str, object]:
            api = self._client()
            if action == "pause":
                return api.pause("所有者在本机客户端暂停")
            if action == "resume":
                return api.resume("所有者在本机客户端恢复")
            if action == "kill":
                return api.kill("所有者在本机客户端启用 Kill Switch")
            return api.unkill("所有者在本机客户端解除 Kill Switch")

        def on_success(result: object) -> None:
            payload = result if isinstance(result, dict) else {}
            self.set_status(f"{label}已执行")
            messagebox.showinfo("操作成功", f"{label}已执行。\n返回：{pretty_json(payload)}")
            self.refresh_overview()

        self._submit(
            "control",
            work,
            on_success,
            lambda exc: self._action_failed(label, exc),
            busy_widgets=self.control_buttons,
            busy_message=f"正在执行：{label}…",
        )
