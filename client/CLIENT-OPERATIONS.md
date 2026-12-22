# 验收、测试与故障排查

[返回总览](./README.md)

## 4. 错误处理与超时

| 场景 | 客户端行为 |
| --- | --- |
| HTTP 401 | 中文提示“认证失败（HTTP 401）”，指引检查 adminServer 与令牌文件 |
| HTTP 500 | 显示服务端中文消息与错误码（若有）；不崩溃 |
| 网络不可达 | “无法连接本机管理 API（地址）：原因”，附排查步骤 |
| 超时 | 中文提示，并提醒长任务可能仍在服务端，先刷新不要重复提交 |
| HTTP 200 + `ok=false` | 显示“后端拒绝（错误码 X）：消息”，如 `PUBLISH_MODE_DISABLED` |
| 配置/令牌文件问题 | 中文提示路径与修复方法；不会发起请求 |

所有请求都有显式超时：普通 20s；创作/重写/审核/核验 120s；准备 150s；发表 180s。
长任务使用后台线程 + 主线程 `after` 轮询回调，UI 不会冻结。

---

## 5. 截图（验收）

- `client/screenshots/01-overview-live.png`：真实管理 API 的概览页（已连接）
- `client/screenshots/02-create.png`：创作页
- `client/screenshots/03-approvals-live.png`：待审批页（真实 pending 审批：正文摘要、完整内容哈希、过期时间）
- `client/screenshots/04-tasks-live.png`：任务页（真实任务：待审批 / 已批准两种状态，详情/审计/操作按钮）
- `client/screenshots/05-history-live.png`：历史页
- `client/screenshots/06-unconnected.png`：管理 API 不可达时的明确错误提示（不是崩溃）

截图使用 `pythonw.exe` + PowerShell `System.Drawing` 截屏；截图不包含令牌，也不会显示设置页的令牌内容。

---

## 6. 测试

```powershell
cd D:\dsh插插\dsh-moments-agent
D:\dsh\resources\runtime\primary-runtime\dependencies\python\python.exe -m unittest discover -s client/tests -v
```

本机实测（2026-10-25，Python 3.11.2）：**177 项全部通过**（同一命令也适用于 DSH 自带 Python 3.12）。

测试使用 `client/tests/fake_admin_server.py` 启动 127.0.0.1 随机端口的假管理 API，
不访问网络、不依赖真实插件、不使用真实令牌（令牌运行时随机生成）。覆盖：

- 令牌读取、鉴权头、每次请求重新读取令牌、令牌缺失/为空/过短、令牌不出现在错误或状态中；
- GET 解析（health/status/tasks/detail/approvals/history/persona/config/assets raw）；
- POST JSON（workflow/draft、compose、review、request-approval、prepare、publish、cancel、approve/reject、pause/resume/kill/unkill、uncertain resolve、attempts verify）；
- 社交记忆（`/api/chat-memory` 读取、设置保存、立即同步含跳过原因、PATCH 修正成员印象、DELETE 单条印象 / 整个会话；假服务状态可交互，便于手工核对界面）；
- 自动配置（`GET/POST /api/client/auto-configure`：只读预览不触发 apply、缺 `X-Requested-With` 403、`apply=false` 不写、`apply=true` 返回 `backupPath`、未知字段/非法 body 400、计划 `errors`（profile 不存在 / 条目边界不可识别等）400 中文说明、模块缺失 503「自动配置模块未就绪」、写入锁释放；测试用假模块整体替换 `client.auto_configure`，不触真实文件系统/网络）；
- 首次启动自动配置（`GET /api/client/first-run`：无配置=needs、已完成=false、`refresh=1` 强制重算、10 分钟缓存复用、检测 pending 不阻塞端点、检测异常/模块缺失/计划 errors 降级、apply 成功后写 `client/moments-client.json` 并同步 `ClientState`、客户端配置写失败只 warning、`browser_url` 首次启动标记；全部用假模块 + 每用例独立临时 CONFIG_PATH/SETUP_STATE_PATH，不读写真实 `~/.dsh`、真实客户端配置和真实网络）；
- Web 代理 DELETE / PATCH（`/proxy/api/*` 注入令牌并转发请求体，跨站/非本机请求仍被拒绝，原 `memories` 删除端点不回归）；
- 401 / 500 / 404 / business error / 连接拒绝 / 超时 / 非法 JSON 的错误映射；
- 非回环地址拒绝、缺失端口、路径、超时时间范围检查；
- 配置加载/保存、相对路径、配置中绝不写入令牌、脱敏视图不含令牌。

---

## 7. 已知限制

1. **不替代 DSH 客户端或管理页**：它只是本机管理 API 的桌面壳；插件卸载/禁用后不可用。
2. **发表默认不可用**：默认 `PREPARE_ONLY`；真实发表需要显式切换到 `APPROVAL_REQUIRED`（一次性审批）
   或 `POLICY_AUTONOMOUS`（免逐条审批），并让内置执行器具备对应发表权限，且账号/版本/桌面状态全部通过。
   第三档已于 2026-10-25 真机验收 1 条，但仍受每日上限、最小间隔、静默时段与 Kill Switch 约束，建议小额度运行并人工抽查。
3. **准备朋友圈依赖桌面执行器**：执行器未启用/微信不可交互时，准备操作返回明确错误码。
4. **Pillow 可选**：系统 Python 无 Pillow 时，JPEG 缩略图降级为文字占位；PNG/GIF 仍可预览。
5. **UNCERTAIN 必须人工处理**：客户端不会自动收敛，只能核验或人工核对；禁止重复发表。
6. **列表上限**：任务 100、待审批 20、历史 20（与 API 契约一致），客户端不做本地缓存。
7. **测试临时目录残留**：早期一次测试使用了 `tempfile.TemporaryDirectory`（mode=0o700）。
   在 DSH Python 3.12 + Windows 沙箱下此模式会创建 ACL 受限目录，后续进程（包括创建者）
   无法删除；因此 `client/tests/.tmp/`（已隐藏）和 `client/tests/` 下可能残留少量空目录。
   这些目录不含源码/凭据/测试数据，也不影响测试。后续测试已改为默认权限的 `os.makedirs`
   （见 `client/tests/__init__.py` 的 `WorkspaceTempDir`）。清理需在 Host 侧完全权限删除。
8. **社交记忆默认关闭并依赖新版插件**：管理卡片需要插件提供 `/api/chat-memory*` 端点（旧版插件会显示“未提供该接口”，不会伪造成功）。只有显式开启后才读取 WeChatAgent 白名单内的群聊，私聊需单独开启；关闭总开关后仍可查看、删除已保存的人物印象或清除会话，但修正印象需先开启（与插件校验一致）。管理面展示的本机昵称仅在本机使用，编辑/删除人物印象只改本地数据，不会修改微信聊天记录，也不会批准或发表内容。
9. **只在本机使用**：客户端拒绝非回环地址，不支持远程管理（符合管理 API 设计）。

---

## 8. 故障排查

| 现象 | 处理 |
| --- | --- |
| “无法连接本机管理 API” | 确认 DSH 正在运行、插件已启用 `adminServer`、端口 18766、插件已重载 |
| “认证失败（HTTP 401）” | 检查 `data/admin-token.txt` 是否存在且为最新；重新启用插件或重载后重试 |
| “找不到管理令牌文件” | 插件尚未生成令牌：启用 `adminServer` 后访问一次管理页/重载插件 |
| 请求超时 | 长任务可能仍在执行：稍后刷新任务列表，不要重复提交写操作 |
| 发表返回 `PUBLISH_MODE_DISABLED` | 当前是 `PREPARE_ONLY`，这是预期保护；真实发表需审批 + 执行器 `--allow-publish` |
| 批准返回 `CONTENT_CHANGED` | 审批后内容被修改，需重新申请审批 |
| 返回 `UNCERTAIN_REQUIRES_MANUAL_CHECK` | 先人工核对朋友圈，再用“核验尝试”或“人工核对 UNCERTAIN” |
| 准备/发表返回 `PRIVILEGE_REQUIRED` | 执行器被配置为 `--geometry-require-admin` 但未提权，或微信进程已提权/提权状态无法确认；用管理员启动客户端，或确认微信以普通权限运行后重试 |
| 准备/发表返回 `WINDOW_BLOCKED` | 微信不在前台、窗口被移出工作区或被弹窗遮挡，屏幕捕获会拒绝继续；把微信窗口保持在前台且不遮挡后重试 |
| 执行器 `ocrAvailable=false` | OCR helper（RapidOCR 或 Windows OCR）不可用；运行 `scripts/install-desktop-deps.ps1` 安装依赖后重启客户端 |
| 图片无法预览 | 系统 Python 无 Pillow：使用 DSH 自带 Python，或接受文字占位降级 |

---

## 9. 目录结构

```text
client/
├─ app.py                       # Tkinter UI（六页 + 后台线程 + 二次确认）
├─ api_client.py                # 管理 API 客户端（urllib，令牌不落盘）
├─ auto_configure.py            # 自动配置核心：检测 profile/WeChatAgent → 预览 → 备份写入（CLI 可独立运行）
├─ config.py                    # 客户端配置读写（脱敏、不保存令牌）
├─ moments-client.example.json  # 配置模板
├─ README.md
├─ tests/
│  ├─ __init__.py               # 工作区临时目录辅助
│  ├─ README.md                 # 测试说明与已知 ACL 残留
│  ├─ fake_admin_server.py      # 假管理 API（随机端口 + 故障注入 + 社交记忆可交互示例）
│  ├─ test_api_client.py        # API/错误映射与社交记忆端点测试
│  ├─ test_auto_configure.py    # 自动配置核心（渲染/合并/备份/原子写/profile/CLI）
│  ├─ test_config.py            # 配置/令牌安全测试
│  └─ test_web_server.py        # 本地 Web 服务（自动配置端点、鉴权、代理、静态文件）
└─ screenshots/                 # 验收截图
Start-Moments-Client.cmd        # 项目根启动器
```
