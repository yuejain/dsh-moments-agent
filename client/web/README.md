# DSH Moments Agent · Web 客户端（client/web）

现代桌面级 Web 管理客户端，替代 Tkinter 成为默认图形界面。原生 HTML / CSS / JavaScript，
无框架、无构建、无 npm、无 CDN、无外部图片或字体；图标全部是内联 SVG。

- 页面入口：`http://127.0.0.1:18770/`
- hash 路由：`#/dashboard`、`#/setup`、`#/compose`（兼容 `#/create`）、`#/approvals`、`#/tasks`、`#/history`、`#/settings`
- 管理 API 通过本地服务的 `/proxy/api/*` 访问；管理令牌由服务端从 tokenFile 读取并注入，**前端永远拿不到 token**。
- 首次配置进度通过 `/api/client/setup-state` 持久化到 `client/setup-state.json`（只有步骤布尔值与完成时间，不含凭据）。

## 文件结构

```
client/web/
├── index.html      # SPA 壳：侧边栏、顶栏、内联 SVG 图标 sprite、Toast/Modal 挂载点
├── styles.css      # 样式入口，按层叠顺序引入 styles/ 下的页面与组件
├── app.js          # ES 模块入口，启动工作台
├── modules/        # 路由、API、共享状态与各页面
├── styles/         # 主题、控件、布局与响应式规则
├── README.md       # 本文件
└── screenshots/    # 验收截图（概览 / 创作 / 待审批 / 任务 / 历史 / 设置 / 首次配置 / 窄窗口 / Modal）
```

## 启动

```powershell
# 使用已配置好的客户端服务（本项目默认 18770）
python client/server.py --no-browser --port 18770

# 然后用 Edge/Chrome 打开
start http://127.0.0.1:18770/
```

也可以直接使用项目根目录的 `Start-Moments-Client.cmd`。

`client/server.py` 是静态服务 + 代理，**不属于前端交付物，本目录不修改它**。
浏览器只访问 `127.0.0.1:18770`，管理 API（默认 `127.0.0.1:18766`）只被服务端以注入令牌的方式访问。

## 页面与功能

### 首次配置 `#/setup`
- 8 步「从零到第一条真实朋友圈」教程：A 插件/管理 API → B WeChatAgent → C 代理规则模式 → D 账号复用 → E 桌面执行器（geometry + OCR，管理员）→ F 插件 token 与发布模式 → G 第一条演练（只准备不发表）→ H 第一条真实发布 + 核验/回滚
- 每步包含：目标、前置条件、可一键复制的完整命令/配置、预期结果、失败排查项、相关错误码、完成勾选
- 顶部「环境自检」并行读取 `client/info`、`health`、`status`、`config`，渲染通过/注意/未通过检查项；每项可展开查看原因与「查看第 X 步」，不伪造通过
- 进度条 + 步骤时间线；勾选即写入 setup-state，刷新/重启保留；全部勾选后可「完成配置」，完成页展示进入概览与安全边界摘要
- 常见错误速查：TOKEN_MISSING、ADMIN_API_UNREACHABLE、ACCOUNT_MISMATCH、CLIENT_VERSION_UNSUPPORTED、PUBLISH_MODE_DISABLED、PRIVILEGE_REQUIRED、OCR_UNAVAILABLE、EDITOR_NOT_OPENED、PUBLISH_UNCERTAIN、CONTENT_CHANGED、微信「文字未发送」等，按「现象 / 原因 / 处理」展示
- 首次启动（`client/moments-client.json` 缺失或 setup-state 未完成）在概览页弹出「欢迎 / 自动配置」Modal：只读检测并预览插件配置，写入必须勾选二次确认（详见下节）；「稍后」按客户端版本写入 localStorage，不再自动弹出，可在本页「自动配置本机环境」重新打开；旧的全屏向导仅在首次启动接口不可用时兜底
- 命令中的项目路径 / DSH Python / wxid 为本机验证值，换机器请替换为实际值；页面只读取健康状态并保存进度，不会批准、准备或发表
- **第 06 步「自动配置插件（推荐）」卡片**：只读检测本机 DSH profile / WeChatAgent 并预览将要写入的 `cordis.patch.yml` 插件条目（折叠只读 `<pre>`，含路径不含令牌），展示 profile、patch 路径、dataDir、Reader/Hook 地址、账号（掩码）、模型、changedFields、warnings / errors；「写入配置（先备份）」经 Modal 二次确认（明确会替换该插件条目、不改其他插件、先自动备份、重启 DSH 后才生效）后才调用写入端点，成功后展示备份路径与重启提醒，失败展示中文原因。检测/预览不写文件，写入不会自动执行；多 profile 环境可在卡片内填 profile 名称重新检测。检测失败或字段缺失时，下方手工教程完整保留可回退

#### 首次启动自动配置引导（欢迎弹窗）

- 触发：`client/moments-client.json` 缺失或 setup-state 未完成；`server.py` 打开浏览器时给 URL 加 `?firstrun=1`（hash 路由不受影响），前端启动后读取 `GET /api/client/first-run`（只读；`?refresh=1` 强制重算）。
- 弹窗内容：只读检测结果（profile、patch 路径、dataDir、Reader/Hook、微信账号掩码、模型、changedFields、warnings / errors、可展开只读 YAML 预览）；检测 pending 时显示加载态并自动轮询（最多 4 次），不阻塞页面。
- 按钮行为：
  - **一键自动配置（先备份）** → 再弹二次确认 Modal：必须勾选「我已核对预览」才可提交，明确说明会整块替换该 profile 的 `dsh-moments-agent` 条目、不动其他插件/注释/`!!js`、写前自动备份、写入后必须重启 DSH；确认后 `POST /api/client/auto-configure {apply:true}`。成功视图展示备份路径、`clientConfig`（baseUrl / tokenFile / dataDir）与「需重启 DSH」提醒，并记录 dismiss（下次不再自动弹）。
  - **按教程手动配置** → 关闭弹窗并跳到 `#/setup/config`（第 06 步手工教程）。
  - **稍后** → 按客户端版本写入 `localStorage`（`dsh-moments.firstrun-welcome.dismissed.<clientVersion>`），不再自动弹出；首次配置页「自动配置本机环境」可随时重新打开（不受 dismiss 限制）。
  - 检测失败 / 自动配置模块未就绪 / 首次启动接口不可用：显示中文原因并提供手工教程入口，可继续进入应用；接口完全不可用时回退旧全屏向导（setup-state 未完成时）。
- **绝不静默写入**：检测与预览只读；只有勾选二次确认后的 `apply=true` 才会写文件。取消二次确认会回到欢迎弹窗，不发起写请求。

### 概览 `#/dashboard`
- Hero：整体健康状态 + 一句话说明 + 模式徽章 + 「生成草稿 / 查看待审批」快捷入口
- 系统健康：数据库 / 模型 / 微信通道 / 桌面执行器 / 图像 Provider 状态灯与中文说明
- 控制状态：发布模式、暂停、Kill Switch、自主调度、所有者通道、待审批数量
- 任务分布：CSS `conic-gradient` 圆环 + 图例条形，不引第三方图表库
- 最近任务：状态色、主题、草稿版本/语气、相对时间，点击直达任务详情
- 待审批提醒：正文摘要、审批 ID、过期倒计时、快捷核对入口

### 创作 `#/compose`
- 表单：主题、来源类型（与插件 `SOURCE_TYPES` 对齐）、来源依据、创作动机
- 一键工作流进度：选题 → 文案 → 审核 → 申请审批（生成中显示骨架屏与已用时）
- 结果卡：正文全文、语气、字数、审核 notes、风险标记、审批 ID/过期倒计时/完整 contentHash、复制全文、跳转待审批/任务
- 模型返回 `silent=true` 时展示「这次选择沉默」及原因，不创建任务
- 不会准备朋友圈，更不会发表

### 待审批 `#/approvals`
- 左列表：状态、审批 ID、正文摘要、内容哈希前 16 位、过期倒计时
- 右详情：正文全文、图片预览（`/proxy/api/assets/{id}/raw`）、完整内容哈希、素材清单哈希、可见范围、目标账号、审批渠道、创建/过期时间
- 批准 / 拒绝都必须二次确认：
  - 批准 Modal 展示**完整 contentHash**，提示「改写文案/图片/可见范围/账号会导致审批失效」，必须勾选「我已核对」后按钮才可用
  - 拒绝 Modal 可填写原因（写入审计）
- 错误码原样展示（例如 HTTP 500 无 errorCode 时展示 `HTTP_500`，不伪造成功）

### 任务 `#/tasks`
- 筛选 chips：全部 / 待审批 / 已批准 / 已准备 / 失败·异常 / 已发表
- 左列表 + 右详情：状态时间线（基于 `audit` 事件，最新一条高亮）、想法、草稿与历史版本、素材缩略图、审批记录、发布尝试/核验结果、图片任务、技术标识
- 操作：重写并审核、只审核、申请审批、准备（不发表）、发表、取消、核验
- 「准备」需要 `APPROVED`；「发表」在 `PREPARE_ONLY` 下为**禁用样式**，悬停提示「当前为 PREPARE_ONLY，仅准备图文，不点击发表」；`APPROVAL_REQUIRED` 等允许模式下才会打开二次确认 Modal，并在其中展示完整 contentHash 与后端错误（如 `PUBLISH_MODE_DISABLED`），不伪造成功

### 历史 `#/history`
- 已发表时间线（正文、可见范围、核验状态、哈希、账号）
- 候选主题列表（来源类型、时间、novelty、跳转任务）
- 空状态文案友好，说明当前发布模式

### 设置 `#/settings`
- 连接与运行：客户端服务/版本、管理 API、插件版本、数据库、令牌文件**路径与是否存在**、数据目录
- 安全说明：**不显示令牌内容，不写入浏览器存储 / 日志 / 截图**
- 客户端配置：`baseUrl` / `tokenFile` / `dataDir`，保存到 `/api/client/config`（写入 `client/moments-client.json`，不含令牌）
- 所有者控制：暂停 / 恢复、Kill Switch 启用 / 解除，全部二次确认；展示策略摘要（每日上限、最小间隔、静默时段、审批有效期等）
- 人格与配图风格：在本地数据库中编辑 SOUL / 视觉风格并保存（POST `/proxy/api/persona`，仅本机回环；内容不会发送到外部服务）
- **社交记忆**：总开关与「包含私聊」开关、会话/消息/人物印象统计、立即同步（展示新消息数、印象更新数、跳过原因）、会话与人物印象列表；成员印象可编辑（别名 / 摘要 / 标签 / 话题 / 风格）或删除，会话可整体清除。默认关闭，只有显式开启后才读取插件白名单内的群聊（私聊需单独开启）；真实昵称只在本机页面展示，不进入提示词或朋友圈；数据来自 `/proxy/api/chat-memory*`（GET / POST settings / POST sync / PATCH·DELETE members / DELETE conversations）
- 配置引导：显示首次配置进度与百分比，可「重新打开配置教程」或「打开首次向导」
- 本地操作：打开数据目录、退出客户端（调用 `shutdown` 后显示「客户端已退出」）

- [技术约定、设计与验收](./UI-REFERENCE.md)
