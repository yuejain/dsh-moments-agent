# 测试证据与端到端验收

[返回总览](./AUTOPUBLISH_CHAIN_AUDIT.md)

## 4. 测试证据（本轮新增/执行）

新增文件：`tests/integration/autonomous-publish.test.mjs`（11 项，Mock LLM / MockOwnerChannel / MockDesktop / 临时 SQLite，无 GUI、无网络桌面执行器）。

```powershell
cd D:\dsh插插\dsh-moments-agent
npm run build            # tsc 通过（exit 0）
node --test --test-isolation=none `
  tests/integration/autonomous-publish.test.mjs `
  tests/unit/publisher.test.mjs `
  tests/unit/humanize-policy.test.mjs `
  tests/integration/publish-modes.test.mjs `
  tests/integration/humanize-flow.test.mjs
```

结果：`tests 54 / pass 54 / fail 0 / skipped 0`（新文件 11、publisher 6、humanize-policy 19、publish-modes 10、humanize-flow 8）。

新测试覆盖矩阵：

| 用例 | 断言要点 |
|------|----------|
| (a) 审核即 READY_TO_PUBLISH | `approvalId=null`；`approvals=0`；contentHash/assetManifestHash/accountId 绑定；审计 `draft_reviewed.nextState` |
| (b) 调度全链路 | 排期不改状态；`prepare`→`publish` 顺序；迁移序列 `READY_TO_PUBLISH→QUEUED→PREPARING→PREPARED→PUBLISHING→PUBLISHED`；调用时真实状态分别是 PREPARING/PUBLISHING；`approvalId=''`、`publishMode='POLICY_AUTONOMOUS'`；attempt `VERIFIED`、`approvalId=null`、`verification.verified=true`；`published_posts` 一行；重复 publish/humanizeTick 不再点击 |
| (c) UNCERTAIN | `action=uncertain`；任务/尝试 UNCERTAIN；无 published 行；无待执行排期；`humanize_failed.metadata.uncertain=true`；通知含“人工核对”；+24h 后仍不重发；直接 publish 被拒 |
| (d) PREPARE_ONLY / 暂停 / Kill Switch | 三种情况 tick 均 blocked 且零排期/零桌面调用；PREPARE_ONLY 允许 prepare 但 publish 拒绝；暂停恢复、Kill 解除后链路继续 |
| (e) dailyLimit / minInterval | 上限时 `DAILY_LIMIT` + `nextEligibleAt` 次日 09:00；绕过调度直接准备后 Publisher 仍 `POLICY_DENIED`；最小间隔未到 `MIN_INTERVAL`，到期后成功发表 |
| 附加 | `allowPublish=false`→`PUBLISH_MODE_DISABLED`；微信未就绪→`WECHAT_NOT_READY`；账号不一致→`ACCOUNT_MISMATCH`；准备后内容篡改→`humanize_failed(code=CONTENT_CHANGED)` 且零点击 |

模式同步既有测试（本轮复跑）：

```powershell
python -X utf8 -m unittest client.tests.test_publish_modes -v
# Ran 4 tests ... OK（三档双向权限映射；网络失败保持 PREPARE_ONLY；执行器忙不改权限；非法模式拒绝）
```

## 5. 线上 E2E 前置条件（交由 Lead 执行）

> 目标：让 `task_50f23dfa-7c6e-4fce-ba95-d18cf7977e3d`（READY_TO_PUBLISH，已审核、文本无图、contentHash 已绑定）由 `HumanizeScheduler` **自动**完成 prepare+publish，全程不得人工审批。

### 5.1 前置检查（只读，必须全部满足）

| 项 | 检查方式 | 期望 |
|----|----------|------|
| 插件模式 | `GET /api/publish-mode` | `{"mode":"POLICY_AUTONOMOUS","requireApproval":false}` |
| 自动发送 | `GET /api/humanize` | `enabled=true, active=true`；当前 `blockedReasons=[]` |
| 调度/暂停 | `GET /api/status` | `killSwitch=false, paused=false, scheduleEnabled=true` |
| 目标任务 | `GET /api/status` / `GET /api/tasks/<taskId>` | `state=READY_TO_PUBLISH`、`contentHash`、`accountId` 非空、`attempts=[]`、无审批 |
| 执行器在线 | `GET http://127.0.0.1:18765/health`（`X-Moments-Token: data/desktop-token.txt` 内容） | `ok=true`；`mode` **等于**插件 `publishMode`；`allowPublish=true`；`driver=geometry`；`wechatInstalled=true`；`ocrAvailable=true`（prepare 读回需要）；需要管理员时 `adminPrivilege=true` |
| 微信状态 | 执行器 `GET /wechat/status` | `running=true, loggedIn=true, interactive=true, locked=false, supported=true` |
| 账号一致性 | 插件 `GET /api/status` 的 `accountId` = 任务 `accountId` = 微信当前账号 | 一致；geometry 的 `accountId` 由插件用 Reader/Hook 实时校验补齐（`src/adapters/windows/verified-account.ts:4-28`），因此本机 **Reader 5031 / Hook 30001 必须在运行** |
| 微信客户端前台 | 人工确认 | 微信主窗口存在、已登录、桌面未锁屏（几何驱动要求交互桌面） |
| 数据备份 | 复制 `data/moments.sqlite*`（含 `-wal/-shm`）到备份目录 | 建议，真实发表不可撤销 |

审计时点 live 快照（2026-10-25 12:44–12:49 +08）：

- `/api/publish-mode` = `POLICY_AUTONOMOUS` / `requireApproval=false`；`/api/humanize.enabled=true, active=true`。
- 当前本地 12:44，`activeHours=["09:00","12:00"]` → `lastTick.code=OUTSIDE_ACTIVE_HOURS`，`nextEligibleAt=2026-10-26T01:00:00Z`（次日 09:00），这是**当前自动链路未触发的主要原因**。
- `humanize` 实际参数：`delaySeconds=[90,900]`、`minIntervalSeconds=3600`、`policy.minIntervalMinutes=180`（生效间隔 10800s）、`jitterSeconds=600`、`dailyLimit=2`、`quietHours=["01:00","08:00"]`、`timeZone=Asia/Shanghai`。
- 执行器离线（18765 无监听，`/api/health` 显示“桌面执行器不可达”）；Reader 5031、Hook 30001 在监听；微信进程运行且主窗口“微信”存在。
- 历史真实 prepare 全部失败（见 0.4），`task_50f23dfa-…` 为失败后重建的内容、尚无 attempt。

### 5.2 启动“模式完全匹配”的桌面执行器（二选一）

**方案 A（推荐，权限同步最直接）：独立执行器**（管理员终端；须与插件模式完全一致）

```powershell
cd D:\dsh插插\dsh-moments-agent
# accountId 从 GET /api/status 读取；微信 Hook 基线版本为 4.1.10.27
python -X utf8 desktop/server.py --port 18765 `
  --token-file data/desktop-token.txt `
  --driver geometry --mode POLICY_AUTONOMOUS `
  --allow-publish --geometry-allow-publish `
  --trusted-account-source wechatagent `
  --expected-account <accountId> `
  --assume-client-version 4.1.10.27 `
  --max-publish-click-retries 1 --retry-backoff-seconds 2
# 若 /health 的 ocrAvailable=false 且自动探测失败，再加：
#   --ocr-python <DSH Python 3.12 路径>
```

> 独立执行器是独立进程、无模式同步通道：`--mode` 必须是 `POLICY_AUTONOMOUS`（= 插件当前模式），否则 publish 请求在 `desktop/server.py:505-506` 被拒且任务会变 FAILED（终态）。执行器 token 必须与插件 `desktopExecutor.tokenFile` 指向的 `data/desktop-token.txt` 一致。
> 另注意：`desktop/server.py` **不会**自动读取 `data/desktop-account.txt`（该行为只存在于内置客户端的 `build_executor_config`），`--trusted-account-source wechatagent` 要求显式 `--expected-account`，否则启动即 `ConfigError`。取值可用 `data/desktop-account.txt` 内容或 `GET /api/status` 的 `accountId`。

**方案 B：内置执行器（客户端 EXE/脚本）**

1. 启动客户端（`Start-Moments-Client-Admin.cmd` 或 `python -X utf8 client/server.py ...`），在“设置 → 发表模式”点击**应用并同步模式**（等同 `POST /api/client/publish-mode`，客户端会先把执行器降为 PREPARE_ONLY，再同步为插件模式）。
2. 用 `GET http://127.0.0.1:18765/health` 复核 `mode=POLICY_AUTONOMOUS, allowPublish=true`。
3. 注意 **浏览器心跳停止 60s 后客户端连同内置执行器退出**（`client/server.py:652-661`）——长窗口 E2E 期间保持页面/心跳存活，或改用方案 A。

### 5.3 临时放宽时间/延迟窗口（E2E 必需）

当前配置在活跃时段外且随机延迟 90–900s、间隔 3h，真实 E2E 必须临时放宽。使用管理 API（会自动持久化，便于恢复；只接受白名单字段）：

```powershell
$token = (Get-Content -Raw data\admin-token.txt).Trim()
$h = @{ "X-Moments-Token" = $token; "Content-Type" = "application/json" }

# 放宽：关闭自主创作（避免 E2E 期间新建任务）→ 活跃时段全天 → 零延迟/零抖动/零间隔
$relax = @{
  scheduleEnabled = $false
  policy = @{
    minIntervalMinutes = 0
    humanize = @{
      enabled = $true
      delaySeconds = @(0, 0)
      activeHours = @("00:00", "23:59")
      minIntervalSeconds = 0
      jitterSeconds = 0
    }
  }
} | ConvertTo-Json -Depth 6
Invoke-RestMethod -Uri "http://127.0.0.1:18766/api/automation" -Method Post -Headers $h -Body $relax
```

说明：

- `scheduleEnabled=false` 只关闭“自主创作”，**不影响 humanize tick**；humanize tick 固定每 10s 一次（`Math.min(10, scheduler.tickSeconds)*1000`，`src/runtime.ts:1692-1699`）。
- 若 E2E 时间落在 01:00–08:00，还需把 `policy.quietHours` 改为远离当前的区间（如 `["23:58","23:59"]`）。
- humanize 生效间隔 = `max(humanize.minIntervalSeconds, policy.minIntervalMinutes*60)`，两处都要放宽（上例已置 0）。
- 整点前 10 秒内排期会被 `avoidWholeHour` 顺延 ≤60s（`humanize-scheduler.ts:505-511`），属正常现象。
- `POST /api/automation` 在 Publisher 忙时会返回 CONFLICT，稍后重试即可。
- 上述 relax/restore 载荷已在 Mock 运行时上以 `runtime.updateAutomation` 验证可接受：relax 后 `blockedReasons=[]`、`nextEligibleAt≈now`；restore 后恢复为 live 原值。两种设置均持久化到 `system_settings`（`schedule_config` / `publish_schedule_config`），插件重启后仍生效，因此**恢复步骤不可省略**。

**恢复原配置**（成功或失败都必须执行；值来自 2026-10-25 live 快照）：

```powershell
$restore = @{
  scheduleEnabled = $true
  scheduler = @{ tickSeconds = 60; ideaProbability = 0.05; jitterSeconds = 0 }
  policy = @{
    dailyLimit = 2
    minIntervalMinutes = 180
    quietHours = @("01:00", "08:00")
    timeZone = "Asia/Shanghai"
    humanize = @{
      enabled = $true
      delaySeconds = @(90, 900)
      activeHours = @("09:00", "12:00")
      minIntervalSeconds = 3600
      jitterSeconds = 600
      maxPublishAttempts = 2
      backoffSeconds = @(60, 180)
    }
  }
} | ConvertTo-Json -Depth 6
Invoke-RestMethod -Uri "http://127.0.0.1:18766/api/automation" -Method Post -Headers $h -Body $restore
```

### 5.4 触发后的时间线与观察点

| 时间 | 动作 | 观察 |
|------|------|------|
| t0 | 放宽配置成功 | `GET /api/humanize`：`nextEligibleAt` 变为当前时刻附近 |
| +0–10s | 第一次 tick 排期 | `queue[0]` 出现 `task_50f23dfa-…`；`scheduledAt`≈now；`lastAction.action=humanize_scheduled`；任务仍 READY_TO_PUBLISH |
| +≤10s 起 | 第二次 tick 执行 | 任务 `QUEUED→PREPARING→PREPARED→PUBLISHING→PUBLISHED`；真实 GUI 过程可能 1–3 分钟（prepare 最长约 60s，publish 点击+核验 180s 超时上限） |
| 成功 | — | `GET /api/humanize`: `lastAction.action=humanize_published`、`queue=[]`、`today.published=1`；`GET /api/tasks/<id>`: `task.state=PUBLISHED`、`attempt.state=VERIFIED`、`attempt.verification.verified=true`、`attempt.approvalId=null`；`published_posts` 一行 |
| UNCERTAIN | 点击后无法核验 | 任务/尝试 `UNCERTAIN`；`humanize_failed(metadata.uncertain=true)`；“自动发送-需人工核对”通知（`ownerChannel=manual` 时写入插件日志）；**严禁再次 publish**；人工看朋友圈后用 `POST /api/uncertain/<attemptId>/resolve` `{resolution:"PUBLISHED"\|"FAILED", note:"..."}` 收敛 |
| 失败 | prepare/publish 未点击即失败 | 任务 `FAILED`（终态）+ `errorCode`；`humanize_failed` 审计；需新建内容才能再发 |

日志/DB 观察点：

- 执行器日志 `data/desktop/executor.log`：`收到 prepare 请求 attemptId=...`、`几何驱动已打开朋友圈纯文字编辑器`、`http POST /moments/prepare -> 200`、`http POST /moments/publish -> 200`、`准备失败 ... errorCode=...`。
- 执行器截图目录 `data/desktop/screenshots/`（prepare/verify 证据 PNG）。
- 插件审计（经管理 API，最方便）：`GET /api/tasks/<taskId>` 的 `audit` 字段应含 `humanize_scheduled`、`humanize_published`，以及 `state_transition` 链；`GET /api/humanize` 的 `lastTick/lastAction/lastError`。
- 只读 DB 查询（若需要直接证据，**不要写库**）：

```powershell
node -e "const{DatabaseSync}=require('node:sqlite');const db=new DatabaseSync('data/moments.sqlite',{readOnly:true});console.log(db.prepare('select attempt_id,state,approval_id,mode,error_code from publish_attempts order by created_at desc limit 5').all());console.log(db.prepare('select post_id,task_id,verified,published_at from published_posts order by published_at desc limit 3').all())"
```

（若提示 SQLite 实验性警告属正常；只读打开不会写入 live 数据库。）

### 5.5 常见阻塞码 → 处置

| 观测 | 含义 | 处置 |
|------|------|------|
| `EXECUTOR_UNAVAILABLE` / 插件 health `desktopExecutor unavailable` | 18765 未监听/令牌不匹配 | 启动 5.2 的执行器；核对 `data/desktop-token.txt` |
| `PUBLISH_MODE_DISABLED`（调度阶段） | 执行器 `allowPublish=false`：未 `--allow-publish` 或模式为 PREPARE_ONLY | 用 5.2 重新启动/同步 |
| `PUBLISH_MODE_DISABLED`（publish 阶段，执行器拒绝） | 插件模式 ≠ 执行器 mode（`desktop/server.py:505-506`） | 重同步；任务可能已 FAILED，需新建内容 |
| `WECHAT_NOT_READY` | 微信未运行/未登录/锁屏 | 前台登录解锁后重试 |
| `ACCOUNT_MISMATCH` | 桌面/Reader 账号 ≠ 任务绑定账号 | 切回绑定账号，或重建内容 |
| `OUTSIDE_ACTIVE_HOURS` / `QUIET_HOURS` | 时段限制 | 按 5.3 放宽 |
| `DAILY_LIMIT` / `MIN_INTERVAL` | 配额/间隔 | 放宽或等下一个窗口 |
| `CONTENT_CHANGED`（prepare 阶段，来自执行器） | **本次 E2E 最可能的失败点**：粘贴后 OCR 读回与预期不一致（历史 8 次） | 修 geometry/OCR（Lead），用新任务重试；旧任务已 FAILED 不可复用 |
| `UNCERTAIN` | 已点击但无法核验 | 人工核对朋友圈后 resolve；**绝不重发** |
