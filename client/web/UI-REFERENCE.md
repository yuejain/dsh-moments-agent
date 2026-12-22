# 技术约定、设计与验收

[返回总览](./README.md)

## 技术约定

- **渲染安全**：所有动态数据只用 `textContent` / 文本节点；`app.js` 中没有任何 `innerHTML` 拼接（仅 index.html 内含静态 SVG sprite）。
- **错误归一化**：`fetch` + `AbortController` 超时（普通 20s、工作流 245s、compose/review 95s、社交记忆同步 245s），区分
  `network` / `timeout` / `auth(401 / TOKEN_MISSING)` / `proxy(ADMIN_API_UNREACHABLE)` / `server(5xx)` / `business(ok=false)`，
  业务错误码原样显示。
- **写操作代理**：`client/server.py` 对 `/proxy/api/*` 的 GET / POST / PATCH / DELETE 统一注入管理令牌（PATCH 转发 JSON 请求体），仍只接受本机回环请求并拦截跨站/rebinding；浏览器始终拿不到令牌。社交记忆的设置、修正、删除、清除会话走这些代理端点。
- **自动配置端点**：`GET /api/client/auto-configure` 只读检测并返回脱敏摘要；`POST /api/client/auto-configure`（body `{profile?, apply?}`，必须带 `X-Requested-With: DSHMomentsClient`）在 `apply=false` 时只重新检测、`apply=true` 时由服务端串行备份并原子写入选中 profile。模块缺失返回 503「自动配置模块未就绪」，前置条件错误返回 400 中文说明；页面不接触 `cordis.patch.yml` 文件本身，也不显示任何令牌正文。写入成功且检测到插件 `dataDir` 时，响应还会带 `clientConfig: {updated, baseUrl, tokenFile, dataDir}`（服务端同时更新 `client/moments-client.json` 与 `ClientState`，代理立即从新令牌路径读取）；该步骤失败只进 `warnings`，不影响插件配置。
- **首次启动端点**：`GET /api/client/first-run[?refresh=1]` 返回 `{firstRun, setupCompleted, configMissing, needsAutoConfigure, autoConfigure, reason, checkedAt}`；`needsAutoConfigure` 在首次启动且 `build_plan` 无 errors 并检测到 profile/patch 时为 `true`。自动配置检测在后台线程计算并缓存 10 分钟，端点最多等待约 5 秒，pending 时返回 `needsAutoConfigure: null` + `reason: "检测中"`；`autoConfigure` 只用 `public_summary` 脱敏摘要（不含令牌）。
- **轮询**：概览 / 待审批 / 任务每 15s 刷新；`document.hidden` 时停止轮询，回到可见时立即刷新；刷新为静默渲染，不打断阅读、不重放页面进入动画。
- **危险操作**：批准、拒绝、准备、发表、取消、暂停、恢复、Kill Switch、退出客户端全部走 Modal 二次确认；Esc 关闭、焦点陷阱、点击遮罩关闭（请求进行中禁止关闭）。`PREPARE_ONLY` 下发表按钮被禁用，不会发起提交；允许发表的模式下仍需二次确认并核对 contentHash。
- **审批决策条**：待审批详情底部的「拒绝 / 批准并锁定」为吸底操作条，正文与哈希滚动阅读时始终可见，不遮挡顶部标题与正文。
- **路由**：hash 路由，刷新保持当前页面；任务/审批选中项用 `history.replaceState` 同步到 URL（`#/tasks/<taskId>`、`#/approvals/<approvalId>`）；首次配置步骤同步为 `#/setup/<stepId>`。
- **首次配置状态**：`GET /api/client/setup-state` 返回 `{version,completed,completedAt,steps}`；`POST /api/client/setup-state` 支持 `{steps:{id:boolean}}` 与 `{completed:boolean}`，保存到 `client/setup-state.json`。前端只写这个端点（保存进度/完成），不调用批准、发表、取消、暂停等业务写接口；保存失败会回退勾选并原样展示错误码，不伪造成功。
- **自动向导**：`completed=false` 时，在概览页（`#/dashboard`）首次加载自动打开全屏向导；「稍后再说」只在本会话跳过，下次启动仍出现；完成或 `completed=true` 后不再自动打开。设置页与左侧导航可随时重新打开。**新版首次启动流程接管自动弹出**：`GET /api/client/first-run` 可用时由「欢迎 / 自动配置」Modal 负责（含 localStorage dismiss），只有该接口不可用时才回退到本全屏向导。
- **心跳**：浏览器首次产生用户交互后，每 20s 请求 `/api/client/ping`；服务端在心跳停止 60s 后自动退出（见 `server.py` watchdog）。
  未交互的纯自动化加载不会触发心跳，避免截图/巡检误关服务。
- **无外部依赖**：不使用 npm 包、CDN、外部字体或图片；字体使用系统 UI（Segoe UI / 微软雅黑）。

## 设计系统

`styles.css` 顶部用 CSS 变量集中管理主题：

- 背景 `#07080f`，主色渐变 `#5b8cff → #a06bff`；面板为半透明 + `backdrop-filter` 玻璃拟态
- 状态色：成功 `#3ddc97`、警告 `#ffb547`、危险 `#ff5d73`、信息 `#6aa6ff`、紫色 `#b18cff`
- 圆角 18px（卡片）/ 11px（按钮、输入）；细边框 `rgba(255,255,255,.085)`；柔和阴影
- 断点：`1280px`（卡片换行）、`1180px`（侧栏折叠为图标）、`980px`（双栏改单栏）、`760px`（紧凑顶栏）
- 动效克制：仅页面进入、Modal/Toast、骨架 shimmer；`prefers-reduced-motion` 下全部关闭

## 截图（验收）

以下截图由 Edge headless + CDP 生成（视口 1440×1000 / 窄窗口 1024×800），`screenshots/capture-report.json`
记录了标题、URL hash 与 `consoleErrors: []`（0 errors）；截图不包含管理令牌。

| 文件 | 页面 |
| --- | --- |
| `screenshots/01-dashboard.png` | `#/dashboard` 概览 |
| `screenshots/02-compose.png` | `#/compose` 创作 |
| `screenshots/03-approvals.png` | `#/approvals` 待审批列表 + 详情 |
| `screenshots/04-tasks.png` | `#/tasks/<真实任务 ID>` 任务详情（状态时间线 / 操作按钮） |
| `screenshots/05-history.png` | `#/history` 历史 |
| `screenshots/06-settings.png` | `#/settings` 设置（连接信息、令牌文件是否存在、控制、人格预览） |
| `screenshots/07-narrow-dashboard.png` | 1024×800 窄窗口概览，侧栏折叠为图标 |
| `screenshots/08-narrow-tasks.png` | 1024×800 窄窗口任务页 |
| `screenshots/09-approve-modal.png` | 待审批「批准并锁定」二次确认 Modal（完整 contentHash、核对勾选、未勾选时按钮禁用） |
| `screenshots/10-setup-overview.png` | `#/setup` 首次配置首屏（Hero + 环境自检 + 步骤时间线） |
| `screenshots/11-setup-step-executor.png` | `#/setup/executor` 某一步详情（完整命令 / 预期结果 / 排查） |
| `screenshots/12-setup-self-check.png` | 环境自检结果（检查项展开，显示真实通过与未通过项） |
| `screenshots/13-setup-complete.png` | 全部步骤完成后的完成页（安全边界摘要 + 进入概览） |
| `screenshots/14-setup-wizard.png` | 首次启动自动打开的全屏向导（概览页触发） |
| `screenshots/15-setup-narrow.png` | 1024×800 窄窗口首次配置页 |

截图不得包含管理令牌：本客户端从不把令牌写入 DOM，设置页只显示令牌文件路径与「存在/缺失」；配置教程命令只从文件读取令牌，不在截图里输出 token。

## 已验证 / 限制

已验证（对着 Live 管理 API 只读联调 + Node DOM 仿真跑通全部路由与关键交互）：

- health / status / tasks / approvals / history / persona / config / preview 均能渲染；
- `#/dashboard`、`#/setup`、`#/compose`（兼容 `#/create`）、`#/approvals`、`#/tasks`、`#/history`、`#/settings` 直接访问与切换均正常；
- 首次配置：8 步渲染、步骤选择与 `#/setup/<stepId>` 深链、环境自检（info/health/status/config 并行、通过/注意/未通过与错误码）、勾选写入 setup-state 并可回读、取消勾选回退、全部完成标记 `completed=true`、完成页、设置页入口、首次自动向导 + Esc/稍后再说；
- 首次启动自动配置引导（Edge headless CDP 实测 50+ 项交互全部通过、控制台 0 errors）：欢迎弹窗展示 profile / patch 路径 / dataDir / Reader / Hook / 掩码账号 / 模型 / warnings；二次确认勾选前不能提交且不产生任何写请求；取消二次确认回到欢迎弹窗；「稍后」写入带客户端版本键的 localStorage；首次配置页可重新打开；「按教程手动配置」跳转 `#/setup/config`；写入成功视图展示备份路径 + `clientConfig` + 「需重启 DSH」提醒；pending 加载态自动轮询转为就绪；检测失败降级为手工教程提示；已完成时不再自动弹窗。写入路径用 stub 拦截，未在真实 profile 上写文件；
- 首次配置第 06 步自动配置卡片：检测预览（未写入、可展开只读 YAML 块）、错误中文提示、写入按钮在检测成功前禁用、二次确认 Modal（核对勾选后才可点击）、写入成功展示备份路径 + 「需重启 DSH」提醒；测试中用假模块覆盖端点，不在真实 profile 上写文件；
- 任务与审批选择、批准 Modal（完整哈希、勾选解锁、Esc 关闭）、重写 Modal、暂停 / Kill Switch Modal；
- `PREPARE_ONLY` 下发表按钮禁用 + tooltip 说明，且不调用发表 API；
- 网络中断、401、`ADMIN_API_UNREACHABLE`、业务 `ok=false` 四类错误的界面区分；
- 社交记忆卡片：默认关闭引导、开关二次确认、统计与会话/人物印象渲染、立即同步结果（新消息/印象更新/跳过原因）、编辑与删除成员印象、清除会话、关闭后同步按钮禁用且修正禁用（删除仍可用）；用假管理 API + Edge headless CDP 实测 24 项交互全部通过（含无 JS 异常、仅假服务缺失的 `automation`/`writing-skills` 返回 404）；
- Edge headless 逐页截图控制台 0 errors；业务写 API（批准/拒绝/准备/发表/取消/暂停/Kill Switch）全程未调用；首次配置只写 `/api/client/setup-state`。

已知限制（前端范围之外或未纳入本版）：

- 社交记忆管理面依赖新版插件的 `/api/chat-memory*` 端点；旧版插件返回 404 时卡片显示明确错误，不伪造数据；
- 社交记忆默认关闭；管理面展示的会话真实名称与成员本机昵称仅在本机页面可见（不进入提示词或朋友圈），编辑/删除人物印象与清除会话只影响本地记忆数据；关闭总开关后仍可查看/删除已保存数据，但修正印象需先开启（与插件校验一致）；
- 首次配置进度依赖新版 `client/server.py` 的 `/api/client/setup-state`；旧版服务返回 404/不可用时，页面会显示明确错误且不伪造保存，仍可阅读教程；
- 首次启动自动配置引导依赖新版 `client/server.py` 的 `/api/client/first-run`；旧版服务不可用时回退旧全屏向导（setup-state 未完成时）或直接进入应用，不会静默写文件；自动配置写入仍依赖 `client/auto_configure.py` 与可写 profile；
- 首次配置自动配置卡片依赖 `client/auto_configure.py` 与新版 `client/server.py`；核心模块未就绪时端点返回 503「自动配置模块未就绪」，卡片显示中文错误且不写文件，手工教程仍可用；
- E 步的 `--driver geometry` / `--ocr-python` / `--geometry-allow-publish` 需要包含 geometry + OCR 的执行器版本；旧版 `desktop/server.py` 没有这些参数，教程已提示不要用旧版本真实发布；
- 教程里的路径、DSH Python、wxid、WeChatAgent 安装路径是本机验证值，换机器需替换；代理规则以 FengWo / FlClash 界面为准（C 步有 CSS 示意，不是真实截图）；
- 不提供图片生成 / 上传 / 素材审核界面（依赖插件与手动订阅桥），任务页只展示已有素材；
- 不提供 `uncertain/resolve` 的人工裁决按钮，仅提供「核验」；H 步给出 resolve 命令供所有者手动执行；
- 修改管理 API 地址后需要重开客户端（与服务端行为一致，界面已有提示）；
- 本地客户端服务被关闭后当前页面无法重连，需要重新启动客户端（错误横幅会给出明确提示）；
- 本仓库主客户端的 `adminServer` 若未启用，代理会返回 `TOKEN_MISSING` / `ADMIN_API_UNREACHABLE`，界面会原样展示。
