# DSH Moments Agent —— Windows 桌面执行器（desktop/）

2026-11-04 新增实验性 `--quiet-background`：伪最小化、PrintWindow 内存画布、主窗口/SNS 接力与后台滚轮。[设计、启用方式及验收边界](../docs/QUIET-WINDOW-RELAY.md)。默认关闭。微信 4.2.1.11 已通过公开文字和单图发表验收。

本目录实现 `docs/architecture/desktop-executor-protocol.md` 定义的 Windows 桌面执行器：
在 `127.0.0.1` 上提供受限 HTTP 接口，默认通过 Windows UI Automation 准备朋友圈内容，
**默认绝不点击发表**。TypeScript 插件通过 `src/adapters/types.ts` 中的 `DesktopExecutor`
接口访问本服务。

本目录还提供 **opt-in 的微信 4.x 几何驱动**（`GeometryWechatDriver`）：
使用窗口几何 + 绿色按钮像素检测 + 剪贴板/右键菜单粘贴 + Windows OCR 核验，
并支持有限重试、发布后 OCR 核验与删除/回滚。默认驱动仍是 UIA + `PREPARE_ONLY`，
几何模式必须显式 `--driver geometry` 才启用。

### 1.1.9 关键变化（几何驱动）

- 窗口归一化改为 **1200×900 物理像素**（不再按 DPI 放大到 1800×1350）；已知 profile（1200×900 / 1342×971）按**物理尺寸**匹配。
- 朋友圈编辑器与右键菜单是独立顶层窗口，改为**屏幕捕获**；捕获与点击前必须确认微信在前台，否则 `WINDOW_BLOCKED`。粘贴菜单 fallback 偏移改为 **(40,34)**。
- 进程统一做 Per-Monitor-V2 DPI 感知（独立 Python 执行器与客户端内置执行器都有兜底），`/health`、`/wechat/status` 上报 `processDpiAwareness`。
- 不再无条件要求管理员：默认按微信进程提权状态自动门禁，微信未提权时允许同完整性输入；`--geometry-require-admin` / `desktopExecutor.geometryRequireAdmin` 可强制要求管理员。
- `/health` 与 `/wechat/status` 新增 `geometryRequireAdmin`、`processDpiAwareness`；`/wechat/status` 另新增 `windowNormalization`（`mode=physical-pixels`）等字段。

验收与证据：`docs/audit/GEOMETRY_DPI_1_1_9.md`（只读准备 + 修复细节）、
`docs/audit/AUTO_PUBLISH_LIVE_1_1_9.md`（第三档自动发表真机 E2E，2026-10-25）。
本目录代码随插件 `0.2.7` / 客户端 `1.1.9` 一起打包（`release/dsh-moments-agent-0.2.7.tgz`、
`release/DSH-Moments-Client-1.1.9-win64-exe.zip`）；执行器自身协议版本仍为 `0.1.0`。

## 验收状态（必读）

| 项目 | 状态 | 说明 |
| --- | --- | --- |
| 代码与 Mock 测试 | ✅ 已通过 | `python -X utf8 desktop/tests/run_tests.py`：**271 项，269 通过 / 0 失败 / 2 跳过**（跳过项为需要真实符号链接权限的用例） |
| 默认 UIA 路径 | ✅ 未改变 | 默认驱动仍为 `RealWechatDriver` + `PREPARE_ONLY`，安全门禁未放宽 |
| 几何驱动（单元/Mock） | ✅ 已通过 | 截图、OCR、鼠标、剪贴板、管理员判定、sleep 全部注入，覆盖 prepare/publish/verify/delete/重试上限/非管理员/OCR 失败/物理像素归一化 |
| 真实 OCR（Windows.Media.Ocr） | ✅ 只读验证 | DSH Python 3.12 + winsdk 可用，语言 `zh-Hans-CN`；对第四轮证据图片 OCR 成功（含 bbox） |
| 真实微信几何准备 | ✅ 真机 PASS | 2026-10-25 本机微信 4.1.10.27（150% DPI、非管理员）独立执行器完成窗口物理像素归一化 → 导航 → 长按相机 → 右键粘贴 → OCR 读回，**未点击发表** |
| 真实微信几何发布 | ✅ 真机 E2E PASS | 2026-10-25 第三档 `POLICY_AUTONOMOUS` 自动发表跑通 1 条（humanize 排期 → prepare → 点击发表 → OCR 核验，任务 PUBLISHED / 尝试 VERIFIED / approvalId=null）；见 `docs/audit/AUTO_PUBLISH_LIVE_1_1_9.md` |
| 真实微信几何删除 | ❌ **NOT_TESTED** | 删除/回滚只有 Mock 测试；真实首条动态删除与确认对话框未验收，不得声称已验证 |
| 账号 wxid 读取 | ❌ 几何模式不读取 | 几何驱动绝不猜 wxid；必须用 `--trusted-account-source wechatagent --expected-account ...` 提供已核验账号 |
| 三级发表模式 | 第三档真机 PASS，第一/二档 Mock 回归 | 默认 PREPARE_ONLY 禁止发表；第二档需要审批 ID，第三档允许无审批 ID；独立几何执行器仍需同时启用两项 allow-publish 标志 |
| 路径/Token/回环绑定等安全限制 | ✅ 已验证 | 越界、ADS、junction、超大 body、401/404/405、日志脱敏 |

### 本机真实环境结论（2026-10-23 集成验证）

- 微信已安装：`D:\tencent\Weixin\Weixin.exe`，文件版本 **4.1.15.13**；运行状态以 `/wechat/status` 实时探测为准。
- 注册表仍残留旧版“微信 3.8.0.41”卸载记录，`D:\tencent\WeChat` 是空目录；安装检测以**可执行文件文件版本**为准。
- 执行器桌面端的可选 wheel 位于 `desktop/.vendor/`：`pywinauto 0.6.9`、`comtypes 1.4.17`、
  `pywin32 312`、`winsdk 1.0.0b10`（供 **DSH Python 3.12** 使用）。
- 系统 Python 3.11 只运行标准库实现与全部单元测试；不会 import winsdk/pywinauto/PIL。
- 只读探测结果（未点击、未发布）：
  - geometry `/wechat/status`：`running=true, loggedIn=true, accountId=null, version=4.1.15.13,
    dpiScale=1.5, supported=false`（4.1.15.13 不在几何基线 `4.1.10.27` 内），
    OCR 可用，当前进程非管理员 → 输入类操作会返回 `PRIVILEGE_REQUIRED`。
  - 1.1.9 更新（覆盖上述“非管理员一律拒绝”的结论）：`PRIVILEGE_REQUIRED` 只在微信进程提权/无法确认或显式 `--geometry-require-admin` 时返回；微信未提权时非管理员执行器可正常执行同完整性输入，见 `docs/audit/GEOMETRY_DPI_1_1_9.md`。
  - 正式发布当时仍为 **NOT_TESTED**（2026-10-23 时点；发布已于 2026-10-25 真机 E2E 通过，见上表），不得把本次只读探测当成真实发布验收。
- **不要把 Mock 测试通过理解为真实发布通过。** 真实几何发布/删除必须由 Lead/所有者决定并人工核对。

## 运行

```bat
:: 1) 默认：UIA 驱动 + 仅准备（token 文件不存在时自动生成）
python desktop/server.py --port 18765 --token-file data/desktop-token.txt --mode PREPARE_ONLY

:: 2) 默认 UIA：允许发表（仍需插件侧一次性审批）
python desktop/server.py --port 18765 --token-file data/desktop-token.txt ^
  --mode APPROVAL_REQUIRED --allow-publish ^
  --screenshot-dir data/desktop/screenshots --log-file data/desktop/executor.log

:: 3) 几何驱动：仅准备（opt-in；非管理员可直接运行——微信进程未提权时允许同完整性输入）
python desktop/server.py --port 18765 --token-file data/desktop-token.txt ^
  --driver geometry --mode PREPARE_ONLY ^
  --expected-account wxid_xxx --trusted-account-source wechatagent

:: 4) 几何驱动：允许发布/删除（三重授权，缺一不可）
python desktop/server.py --port 18765 --token-file data/desktop-token.txt ^
  --driver geometry --mode APPROVAL_REQUIRED --allow-publish --geometry-allow-publish ^
  --expected-account wxid_xxx --trusted-account-source wechatagent ^
  --max-publish-click-retries 1 --retry-backoff-seconds 2

:: 5) 强制要求管理员（微信进程已提权或安全加固时；非管理员启动会在输入前返回 PRIVILEGE_REQUIRED）
python desktop/server.py --port 18765 --token-file data/desktop-token.txt ^
  --driver geometry --mode APPROVAL_REQUIRED --allow-publish --geometry-allow-publish ^
  --geometry-require-admin ^
  --expected-account wxid_xxx --trusted-account-source wechatagent
```

几何模式下**必须**提供已核验账号（`trusted_account_source=wechatagent` + `expected_account_id`）：
几何驱动不读取 UIA wxid；使用默认 `uia` 账号来源会按设计返回 `ACCOUNT_MISMATCH`。

输入注入**不再无条件要求管理员**：默认按微信进程提权状态自动门禁——执行器是管理员 → 允许；
非管理员且微信进程未提权 → 允许同完整性输入；微信进程已提权或无法确认 → `PRIVILEGE_REQUIRED`。
`--geometry-require-admin`（或 `desktopExecutor.geometryRequireAdmin`）可强制要求管理员。
判定结果体现在 `/wechat/status` 的 `adminPrivilege` / `geometryRequireAdmin` 与 notes 中，
不会降级为盲点。

执行器启动时会做 Per-Monitor-V2 DPI 感知；几何 prepare 前会把微信窗口统一为
**1200×900 物理像素**，编辑器与右键菜单通过屏幕捕获识别，因此要求微信在前台
（用户切走窗口会返回 `WINDOW_BLOCKED`，不会盲点）。若安装目录版本与 Hook 实际运行版本不一致
（本机安装 4.1.15.13、Hook 运行 4.1.10.27），必须显式 `--assume-client-version 4.1.10.27`。

也可以使用配置文件（扁平执行器配置，CLI 参数优先）：

```bat
python desktop/server.py --config config/desktop-executor.example.json
```

```json
{
  "host": "127.0.0.1",
  "port": 18765,
  "mode": "PREPARE_ONLY",
  "allowPublish": false,
  "driver": "uia",
  "geometryAllowPublish": false,
  "geometryNormalizeWindow": true,
  "geometryRequireAdmin": false,
  "ocrPython": null,
  "maxPublishClickRetries": 1,
  "retryBackoffSeconds": 2,
  "tokenFile": "data/desktop-token.txt",
  "screenshotDir": "data/desktop/screenshots",
  "assetRoots": ["assets"],
  "logFile": "data/desktop/executor.log",
  "expectedAccountId": "wxid_owner",
  "trustedAccountSource": "wechatagent",
  "supportedVersions": ["4.1.10.27"]
}
```

> 真实 token 文件由执行器生成（`secrets.token_hex(32)`，64 位十六进制），
> 尝试用 `os.chmod` + `icacls` 限制为当前用户；失败只告警、不阻断启动。
> 插件应通过 `desktopExecutor.tokenFile` 读取同一个文件。
> 配置文件内的相对路径按**启动时工作目录**解析（与 CLI 参数一致）。

### CLI 参数

| 参数 | 说明 |
| --- | --- |
| `--host` | 只允许 `127.0.0.1` / `localhost`；其他值拒绝启动（退出码 2） |
| `--port` | 监听端口，默认 `18765`；`0` 仅测试用（系统分配临时端口） |
| `--mode` | `PREPARE_ONLY`（默认）、`APPROVAL_REQUIRED` 或 `POLICY_AUTONOMOUS` |
| `--allow-publish` | 显式允许发表点击；缺省绝不点击 |
| `--driver` | `uia`（默认）或 `geometry`（微信 4.x 几何/像素，opt-in） |
| `--geometry-allow-publish` | geometry 驱动额外授权发表/删除；仍需 `--allow-publish` 且模式为第二或第三档 |
| `--geometry-require-admin` | 强制要求执行器具备管理员权限；缺省按微信进程提权状态自动判断（微信未提权时非管理员可执行同完整性输入） |
| `--ocr-python` | OCR helper 使用的 DSH Python 3.12 路径；默认自动探测 |
| `--max-publish-click-retries` | 点击发表后的有限重试次数（0–2，默认 1） |
| `--retry-backoff-seconds` | 几何重试退避秒数（默认 2） |
| `--token-file` | token 文件；不存在时自动生成并收紧权限 |
| `--screenshot-dir` | 截图目录，默认 `data/desktop/screenshots` |
| `--asset-root` | 允许的素材根目录，可重复；默认 `assets` |
| `--log-file` | 日志文件，默认 `data/desktop/executor.log` |
| `--expected-account` | 预期微信账号；`trusted_account_source=wechatagent` 时必填 |
| `--trusted-account-source` | `uia`（默认）或 `wechatagent`；几何模式应使用后者 |
| `--assume-client-version` | 已人工确认的运行中客户端版本（必须在 supportedVersions 内） |
| `--config` | 扁平执行器 JSON 配置（兼容嵌套 MomentsConfig，但非必需） |

环境变量 `DSH_MOMENTS_DESKTOP_TOKEN` 可作为 token 来源（token 文件已存在时以文件为准）。

## 端点

所有请求必须携带 `X-Moments-Token`；认证失败返回 HTTP 401。业务失败仍返回 HTTP 200，
body 含 `ok:false` + `errorCode`；未知端点 404，方法错误 405。成功响应为 JSON，
`GET /moments/preview/{attemptId}` 返回 PNG 字节。

| 方法 | 路径 | 说明 |
| --- | --- | --- |
| GET | `/health` | 执行器/微信/驱动/OCR/管理员/发表权限健康状态（含 `driver/ocrAvailable/adminPrivilege/geometryRequireAdmin/processDpiAwareness`） |
| GET | `/wechat/status` | 运行、登录、账号、版本、交互桌面、锁屏、DPI；含 `driver/ocrAvailable/maxRetries/adminPrivilege/geometryRequireAdmin/processDpiAwareness/windowNormalization` |
| POST | `/moments/prepare` | 打开编辑器、填正文、加图（几何不支持）、读回比对、设可见范围、截图；不点发表 |
| GET | `/moments/preview/{attemptId}` | 返回该 attempt 的 PNG 截图，否则 404 `PREVIEW_NOT_FOUND` |
| POST | `/moments/publish` | 仅在授权条件下：复检内容→（几何：OCR+像素检测）点击→核验 |
| POST | `/moments/delete` | **新增，仅 geometry**：删除已发布动态（attempt 绑定 + 正文匹配 + OCR 确认消失） |
| GET | `/moments/verify/{attemptId}` | 返回 publish 响应中的 `verification` 结构；无记录 404 |
| POST | `/moments/cancel` | 请求停止进行中的准备；已点击发表返回 `ALREADY_SUBMITTED` |

`POST /moments/delete` 请求：

```json
{
  "taskId": "task_...",
  "attemptId": "att_...",
  "contentHash": "64位十六进制",
  "accountId": "wxid_...",
  "expectedText": "审批快照里的完整正文"
}
```

响应：`{ "ok": true, "deleted": true, "uncertain": false, "screenshotPath": "...",
"errorCode": null, "message": "..." }`。仅当 attempt 已点击发表、contentHash/accountId/taskId
与准备快照一致、`expectedText` 与快照正文一致时才允许删除；否则返回
`BAD_REQUEST` / `CONTENT_CHANGED` / `ACCOUNT_MISMATCH` / `DESKTOP_UNSUPPORTED` /
`PUBLISH_MODE_DISABLED`。删除不匹配的多条动态、无法确认时一律返回 uncertain，不盲删。

请求字段与响应 JSON 字段严格遵循协议文档；`prepare` 的 `screenshotDir` 必须与执行器配置的
截图目录一致（只允许该目录内部，拒绝 `..`、绝对路径逃逸、符号链接/重解析点/ADS）。

### 单实例执行锁

`prepare` / `publish` / `delete` 同一时刻只允许一个执行；已有执行时返回 `EXECUTOR_BUSY`。
prepare 成功后的审批快照只保存在内存中（最多 64 条），**同一 attempt 的 publish/delete 必须在同一执行器进程内完成**；
执行器重启后需要重新 prepare。

- [几何驱动与安全边界](./GEOMETRY-DRIVER.md)
- [执行器测试、协议与依赖](./EXECUTOR-VERIFICATION.md)
