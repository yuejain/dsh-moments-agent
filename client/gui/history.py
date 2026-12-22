from __future__ import annotations

from tkinter import ttk

from client.gui.widgets import clear_tree, local_time, make_tree, shorten


class HistoryView:
    def _build_history_tab(self) -> None:
        tab = ttk.Frame(self.notebook, padding=8)
        self.notebook.add(tab, text="历史")
        self.history_tab = tab
        top = ttk.Frame(tab)
        top.pack(fill="x")
        self.history_refresh_btn = ttk.Button(top, text="刷新历史", command=self.refresh_history)
        self.history_refresh_btn.pack(side="left")
        ttk.Label(top, text="（已发布记录与候选主题只读）").pack(side="left", padx=(8, 0))

        pane = ttk.Panedwindow(tab, orient="vertical")
        pane.pack(fill="both", expand=True, pady=(6, 0))

        published_frame = ttk.LabelFrame(pane, text="已发布（/api/history published）", padding=6)
        published_body, self.published_tree = make_tree(
            published_frame,
            [
                ("time", "发表时间", 140, "w"),
                ("account", "账号", 150, "w"),
                ("visibility", "可见范围", 80, "w"),
                ("verified", "已核验", 70, "w"),
                ("text", "正文摘要", 360, "w"),
                ("post", "postId", 180, "w"),
            ],
            height=8,
        )
        published_body.pack(fill="both", expand=True)
        pane.add(published_frame, weight=1)

        ideas_frame = ttk.LabelFrame(pane, text="候选主题（/api/history ideas）", padding=6)
        ideas_body, self.ideas_tree = make_tree(
            ideas_frame,
            [
                ("time", "创建时间", 140, "w"),
                ("topic", "主题", 360, "w"),
                ("source", "来源", 130, "w"),
                ("scores", "评分", 200, "w"),
                ("task", "任务", 180, "w"),
            ],
            height=7,
        )
        ideas_body.pack(fill="both", expand=True)
        pane.add(ideas_frame, weight=1)

    def refresh_history(self) -> None:
        self._submit(
            "history",
            lambda: self._client().history(20),
            self._on_history_success,
            self._on_history_error,
            busy_widgets=[self.history_refresh_btn],
            busy_message="正在读取历史记录…",
        )

    def _on_history_success(self, data: object) -> None:
        payload = data if isinstance(data, dict) else {}
        self.history_data = payload
        clear_tree(self.published_tree)
        clear_tree(self.ideas_tree)
        published = payload.get("published") or []
        ideas = payload.get("ideas") or []
        for post in published if isinstance(published, list) else []:
            if isinstance(post, dict):
                self.published_tree.insert(
                    "",
                    "end",
                    values=(
                        local_time(post.get("publishedAt")),
                        post.get("accountId") or "—",
                        post.get("visibility") or "—",
                        "是" if post.get("verified") else "否",
                        shorten(post.get("text"), 60),
                        post.get("postId") or "—",
                    ),
                )
        for idea in ideas if isinstance(ideas, list) else []:
            if isinstance(idea, dict):
                self.ideas_tree.insert(
                    "",
                    "end",
                    values=(
                        local_time(idea.get("createdAt")),
                        idea.get("topic") or "—",
                        idea.get("sourceType") or "—",
                        f"n={idea.get('noveltyScore')} p={idea.get('personaScore')} r={idea.get('relevanceScore')}",
                        idea.get("taskId") or "—",
                    ),
                )
        self.set_status(f"历史：已发布 {len(published)} 条，候选主题 {len(ideas)} 条")

    def _on_history_error(self, exc: object) -> None:
        clear_tree(self.published_tree)
        clear_tree(self.ideas_tree)
        self.set_status(f"历史加载失败：{shorten(self._user_error(exc), 120)}")
