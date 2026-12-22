# 免审批自动发布链路（POLICY_AUTONOMOUS）审计与线上 E2E 前置条件

- 日期：2026-10-25（Asia/Shanghai），审计时点约 12:42–13:05
- 被测版本：插件 `dsh-moments-agent@0.2.6`（`dist` 由 `npm run build` 生成）、客户端 `client/server.py` VERSION=1.1.8、桌面执行器 `desktop/server.py`；同一份代码随后打包为插件 0.2.7 / 客户端 1.1.9（代码相同、仅版本号提升）
- 责任边界：本审计不驱动微信 GUI、不启动真实桌面执行器/客户端、不发表任何真实内容。真实 GUI 发表由 Lead 执行。
- 行号说明：`src/**` 行号稳定；`desktop/**` 与 `client/**` 正被 Lead 并发编辑，行号采集于上述时点，若漂移请按函数名定位。

## 0. 结论摘要

1. **链路在 Mock/集成层已完整证明**：`POLICY_AUTONOMOUS` 审核通过 → `READY_TO_PUBLISH`（无审批记录）→ `HumanizeScheduler` tick 排期 → tick 执行 `Publisher.prepare` → `Publisher.publish` → 桌面执行器 `POST /moments/prepare` + `POST /moments/publish` → 任务 `PUBLISHED`、尝试 `VERIFIED`、`approvalId=null`。新增 `tests/integration/autonomous-publish.test.mjs` 11 项全部通过；相关 5 个套件合计 **54/54 通过**。
2. **未发现 `src/publishing/**` 或 `client/server.py` 中需要修补的确定性缺陷**。本轮不改生产代码，只新增测试与本文档。
3. **模式同步逻辑自洽**：内置执行器可发表 ⟺ 插件模式为非 `PREPARE_ONLY` 的第二/第三档；客户端把插件返回的 `mode` 原样写入执行器 `mode/allow_publish/geometry_allow_publish`，**执行器 `mode` 必须与插件 `publishMode` 完全相等**（`desktop/server.py:505-506` 的请求模式交叉校验）。任何同步失败（无令牌、网络错误、HTTP 错误、插件返回异常）都保持 `PREPARE_ONLY`。
4. **线上 E2E 的真正风险不在 Policy/状态机，而在几何执行器的 prepare 阶段**：`data/desktop/executor.log` 显示 2026-10-24 至 2026-10-25 共 **8 次**真实 prepare 尝试均以 `CONTENT_CHANGED`（“粘贴后 OCR 读回正文与预期不一致，未点击发表”）失败（10-24 七次、10-25 一次），最近一次为 2026-10-25T04:27:37Z（任务 `task_3473694a-…`，随后任务 FAILED）。**当前处于 `READY_TO_PUBLISH` 的 `task_50f23dfa-…` 是那次失败后新建的内容**；自动链路能否发布，取决于 Lead 的 geometry/OCR 修复 + 管理员权限 + 交互桌面。
5. 线上模式/调度配置已具备第三档条件（`publishMode=POLICY_AUTONOMOUS`、`requireApproval=false`、`humanize.enabled=true`、`scheduleEnabled=true`），但**当前时间不在活跃时段**（live 快照 12:44 本地，`activeHours 09:00–12:00`），且**桌面执行器离线**。E2E 必须临时放宽时段/延迟并先启动模式匹配的执行器；第 5 节给出可直接执行的命令与恢复步骤。

## 1. 链路图（第三档：无逐条审批）

```
[内容生产]
  runtime.createIdea -> composeDraft -> reviewDraft
        │  review.passed && publishMode==='POLICY_AUTONOMOUS'
        ▼
  REVIEWING ──► READY_TO_PUBLISH          （src/runtime.ts:822-832；无审批记录）
        │
        │  每 ≤10s 一次 HumanizeScheduler.tick()（与 scheduleEnabled 无关；src/runtime.ts:1692-1699）
        ▼
  tick#1 scheduleNext: humanize-policy.planHumanizeTick
        │   门禁：humanize.enabled / 模式 / kill / pause / 状态 / 执行器 / 微信 / 账号 /
        │         去重 / dailyLimit / quietHours / activeHours / minInterval
        │   → system_settings.humanize_state 持久化 entry(scheduledAt=now+delay)
        ▼
  tick#2 executeEntry: evaluateHumanizeCandidate（到点复检）
        │
        ├─► Publisher.prepare(taskId, 'humanize')
        │      READY_TO_PUBLISH ─► QUEUED ─► PREPARING
        │      attempt: PLANNED ─► PREPARING
        │      HTTP POST /moments/prepare（text/assets/visibility/contentHash/accountId）
        │      PREPARING ─► PREPARED；attempt ─► PREPARED
        │
        └─► Publisher.publish(taskId, approvalId=null, 'humanize')
               PUBLISHED? 不是；状态必须 PREPARED
               attempt.mode === config.publishMode（准备后换模式会被拒绝）
               snapshot.contentHash === task.contentHash
               policy.evaluatePublish + assertTimeLimits（日上限/最小间隔/安静时段）
               事务：attempt ─► PUBLISHING，任务 ─► PUBLISHING（审批仅在第二档核销）
               HTTP POST /moments/publish（approvalId:'', publishMode:'POLICY_AUTONOMOUS'）
                    │
                    ├─ submitted && verified → published_posts 落库，attempt ─► VERIFIED，任务 ─► PUBLISHED
                    ├─ submitted && !verified → 任务/attempt ─► UNCERTAIN（永不自动重试，通知人工核对）
                    └─ !submitted → attempt/任务 ─► FAILED（未点击；转人工）
```

关键性质（测试已覆盖）：

- 第三档**不创建**任何 `approvals` 记录，`attempt.approvalId === null`，publish 请求 `approvalId === ''`。
- 状态序列严格为 `READY_TO_PUBLISH → QUEUED → PREPARING → PREPARED → PUBLISHING → PUBLISHED`；`prepare` 在 `PREPARING` 时调用、`publish` 在 `PUBLISHING` 时调用（测试在 Mock 执行器回调内读取真实 DB 状态断言）。
- 准备/发表两次调用都携带审核时绑定的 `contentHash` 与账号；执行器侧还要对比自身 prepare 快照（`desktop/moments_editor.py:317`、`:324`）。
- 已发布内容重复请求幂等返回，不再点击（`publisher.ts:373-390`、`:459-480`）。
- `UNCERTAIN` 后：调度器清空可执行队列并 `humanize_failed` 审计（`metadata.uncertain=true`），下一 tick 不重发；直接调用 Publisher 也被拒绝（`publisher.ts:392-395`）。

## 2. 门禁矩阵（按链路顺序）

| # | 门禁 | 代码位置 | 行为（第三档） | 测试证据 |
|---|------|----------|----------------|----------|
| 1 | 审核通过后目标状态 | `src/runtime.ts:822-832`、`:804` | 第三档 → `READY_TO_PUBLISH`；第二档 → `READY_FOR_APPROVAL` | 新测试 (a) |
| 2 | `policy.requireApproval` 与模式一致性 | `src/config.ts:543-546` | `POLICY_AUTONOMOUS` 强制 `requireApproval=false`；与 `APPROVAL_REQUIRED` 冲突时报配置错误 | 配置测试 |
| 3 | 模式持久化/恢复 | `src/runtime.ts:154-158`、`:363-385` | 重启恢复 `publish_mode`；存在 PREPARING/PREPARED/PUBLISHING 任务时拒绝切换 | `publish-modes` 模式持久化用例 |
| 4 | Kill Switch | `publish-policy.ts:52-54`；`humanize-policy.ts:305-307`；`humanize-scheduler.ts:450-452` | 立即拒绝，不排期/不点击 | 新测试 (d) |
| 5 | 暂停 | `publish-policy.ts:55-57`；`humanize-policy.ts:308-310`；`humanize-scheduler.ts:453-455` | 同上 | 新测试 (d) |
| 6 | 拟人化总开关 | `humanize-scheduler.ts:445-449`；`humanize-policy.ts:299-301` | 关闭时 tick 立即返回 `HUMANIZE_DISABLED`，不读队列 | `humanize-flow` |
| 7 | 发布模式（准备阶段） | `publish-policy.ts:99-116` | 第三/二档允许 READY_TO_PUBLISH 准备（第一档只允许 APPROVED/READY_FOR_APPROVAL） | 新测试 (d) |
| 8 | 发布模式（点击前） | `publish-policy.ts:119-127` | `PREPARE_ONLY` 立即 `PUBLISH_MODE_DISABLED` | 新测试 (d)、`publish-modes` |
| 9 | 审核快照哈希（文案+素材+可见范围+账号） | `publisher.ts:224-228`、`publish-policy.ts:67-73` | 任务哈希 ≠ 当前快照 → `CONTENT_CHANGED`，不点击 | `publish-modes` 篡改用例、新测试（篡改→humanize_failed） |
| 10 | 幂等键 / 已发布同哈希 | `publisher.ts:230-248`；`publish-policy.ts:64-66` | 同内容哈希已发布 → `DUPLICATE_PUBLISH`；UNCERTAIN/PUBLISHING 旧尝试 → 拒绝 | `publisher`、`publish-modes` |
| 11 | 审批（仅第二档） | `publisher.ts:218-226`、`:401`；`publish-policy.ts:74-95` | 第三档完全跳过审批创建/核销 | 新测试 (a)(b)、`publisher` |
| 12 | 账号绑定 | `publisher.ts:146-154`；`publish-policy.ts:58-63`、`:152-157` | 任务无 accountId / 桌面报告账号不一致 → `ACCOUNT_MISMATCH` | `publisher` 账号用例、新测试（执行器账号不符） |
| 13 | 准备后模式变化 | `publisher.ts:407-409` | `attempt.mode !== config.publishMode` → `CONFLICT`，不点击 | `publish-modes` |
| 14 | 准备后内容变化 | `publisher.ts:410-412` | `attempt.contentHash !== snapshot.contentHash` → `CONTENT_CHANGED` | `publish-modes` |
| 15 | 执行器健康/允许发表 | `publish-policy.ts:130-142`；`humanize-policy.ts:393-401` | 离线/未 `--allow-publish` → 不排期或 `PUBLISH_MODE_DISABLED` | 新测试（allowPublish=false）、`humanize-policy` |
| 16 | 微信运行/登录/版本/交互/锁屏 | `publish-policy.ts:143-163`；`humanize-policy.ts:402-411` | `DESKTOP_PRECONDITION`/`DESKTOP_UNSUPPORTED`/`WECHAT_NOT_READY`/`ACCOUNT_MISMATCH` | `publisher` 锁屏用例、`humanize-policy` |
| 17 | 几何驱动额外授权 | `desktop/config.py:334-341`；`desktop/server.py:508-521`；`desktop/moments_editor.py:276-297` | 需 `--allow-publish` + 第二/三档；geometry 另需 `--geometry-allow-publish` | 桌面测试（Lead 负责） |
| 18 | 执行器“插件模式 = 执行器模式” | `desktop/server.py:505-506` | 请求 `publishMode` 与执行器 `config.mode` 不等 → `PUBLISH_MODE_DISABLED`（未点击，但任务会被记为 FAILED） | 桌面测试 `test_publish_modes.py` |
| 19 | 执行器要求审批 ID（仅第二档） | `desktop/server.py:522-524`；`desktop/moments_editor.py:310-316` | 第三档允许空 approvalId；第二档必须有 | 桌面测试 |
| 20 | 执行器 prepare 快照比对 | `desktop/server.py:526-551`；`desktop/moments_editor.py:317-330` | `contentHash`/`accountId`/`taskId` 与 prepare 记录不一致 → 未点击拒绝 | 桌面测试 |
| 21 | 每日上限 | `humanize-policy.ts:369-375`；`publisher.ts:117-130` | 到点复检 + Publisher 二次校验，`POLICY_DENIED`，不点击；`nextEligibleAt`=次日活跃开始 | 新测试 (e) |
| 22 | 最小间隔（含 jitter 与 `minIntervalMinutes` 取大） | `humanize-policy.ts:177-185`、`:385-391`；`publisher.ts:123-126` | 未到期拒绝；到期后正常发表 | 新测试 (e) |
| 23 | 安静时段 | `humanize-policy.ts:377-379`；`publisher.ts:127-129` | 永不点击；给出安静时段结束时刻 | `humanize-policy` |
| 24 | 活跃时段（左闭右开） | `humanize-policy.ts:212-219`、`:381-383` | 时段外不排期，`nextEligibleAt`=下一次开始时刻 | `humanize-policy`、live 快照 |
| 25 | 随机延迟 + 整点顺延 | `humanize-scheduler.ts:505-511`、`:560-577` | 延迟落在配置区间；整点前 10s 内顺延 ≤60s | `humanize-flow`、新测试（delay 0） |
| 26 | 相似内容/同哈希去重 | `humanize-policy.ts:356-367` | `DUPLICATE_CONTENT`/`SIMILAR_CONTENT` 不排期 | `humanize-flow` |
| 27 | 重试上限 + 指数退避 | `humanize-policy.ts:346-354`、`:188-193`；`humanize-scheduler.ts:755-879` | 可重试错误按退避重排；达到上限转人工；时间类 `POLICY_DENIED` 不消耗次数 | `humanize-flow`、`humanize-policy` |
| 28 | UNCERTAIN 永不自动重试 | `humanize-policy.ts:319-325`；`humanize-scheduler.ts:612-616`、`:808-813`；`publisher.ts:392-395` | 清空排期、审计 `humanize_failed`、通知人工核对；下一 tick 不重发 | 新测试 (c) |
| 29 | 执行器点击幂等（ALREADY_SUBMITTED） | `desktop/server.py:531-541` | 同一 attempt 二次 publish → `ALREADY_SUBMITTED`，映射 `UNCERTAIN_REQUIRES_MANUAL_CHECK` | 桌面测试 |
| 30 | 状态机只允许合法迁移 | `src/domain/state-machine.ts:20-27` | `QUEUED→PREPARING→PREPARED→PUBLISHING→PUBLISHED`；非法顺序抛 `STATE_TRANSITION_DENIED` | 新测试记录迁移序列 |

## 3. 客户端 ↔ 插件 ↔ 桌面执行器 模式同步审计

### 3.1 接口契约

| 环节 | 位置 | 行为 |
|------|------|------|
| 插件只读 | `src/admin/server.ts:205-206` `GET /api/publish-mode` | 返回 `{ok:true,data:{mode,requireApproval}}`，`requireApproval === (mode==='APPROVAL_REQUIRED')`（`src/runtime.ts:359-361`） |
| 插件写入 | `src/admin/server.ts:217-219` `POST /api/publish-mode` | `runtime.updatePublishMode()`：校验三级枚举/`expectedMode`、拒绝执行器忙或存在 PREPARING/PREPARED/PUBLISHING 任务、持久化并审计 |
| 鉴权 | `src/admin/server.ts:61-75` | 仅回环 + `X-Moments-Token`（或 Bearer）常量时间比较 |
| 客户端读/写 | `client/server.py:61-72` `plugin_mode_request()` | GET/POST 同一 URL；令牌来自 tokenFile；校验 `ok` 且 `data.mode ∈ PUBLISH_MODES`，否则 `ValueError` |
| 客户端映射 | `client/server.py:53-58` `apply_executor_mode()` | `config.mode=mode`；`allow_publish = mode!='PREPARE_ONLY'`；`geometry_allow_publish = mode!='PREPARE_ONLY'` |
| 客户端切换 | `client/server.py:75-92` `change_publish_mode()` | 先抢执行器 `_exec_lock` → **先降为 PREPARE_ONLY** → POST 插件 → 成功后才应用插件返回的 `mode`；任何异常都停在 PREPARE_ONLY |
| 客户端启动同步 | `client/server.py:781-794` | 执行器创建后 GET 插件模式并应用；异常 → `apply_executor_mode('PREPARE_ONLY')` + 告警日志 |
| 客户端改连接 | `client/server.py:473-512` | 连接地址/令牌变化时先降 PREPARE_ONLY，返回 `modeSyncRequired:true`，由界面提示重新应用模式 |
| 执行器生效 | `desktop/config.py:334-341` | `effective_allow_publish = allow_publish && mode∈{APPROVAL_REQUIRED,POLICY_AUTONOMOUS}`；geometry 再叠 `geometry_allow_publish` |
| 执行器点击前交叉校验 | `desktop/server.py:505-506` | 请求 `publishMode` 与执行器 `config.mode` **不完全相等** → 拒绝（未点击） |
| 执行器审批 ID | `desktop/server.py:522-524` | 仅 `mode==='APPROVAL_REQUIRED'` 要求非空 approvalId |
| 前端 | `client/web/app.js:695`、`:4291-4319` | 三级单选项；点击“应用并同步模式”→ `POST /api/client/publish-mode {mode, expectedMode}` |

### 3.2 结论逐条核对

- **“插件 POLICY_AUTONOMOUS + requireApproval=false ⟹ 内置执行器可发表”**：✅ 客户端把插件 mode 原样写入执行器；`apply_executor_mode` 对两个非 PREPARE_ONLY 档都置 `allow_publish=true`、`geometry_allow_publish=true`，执行器 `effective_allow_publish/effective_geometry_publish` 随之为 true；publish 请求 `publishMode='POLICY_AUTONOMOUS'` 与执行器 mode 相等，`approvalId=''` 被第三档接受。
- **“插件 APPROVAL_REQUIRED + requireApproval=true ⟹ 执行器可发表但必须有审批 ID”**：✅ 同一同步路径；执行器 mode=APPROVAL_REQUIRED，publish 时强制非空 approvalId（`publisher.ts:401` 传入真实 approvalId）。
- **“任一同步失败保持 PREPARE_ONLY”**：✅ 覆盖无令牌、网络错误、HTTP 错误、返回体非法、启动同步失败、改连接六类路径（`test_publish_modes.py` 验证网络失败与忙时不变；其余由代码审阅确认）。
- **`requireApproval` 字段本身**：客户端不读取，仅使用 `mode`。因插件由 `mode` 派生该字段，当前不存在不一致；但它是冗余契约，若未来变更需同步（见 6.2 建议）。
- **执行器“可发表”的严格条件是 mode 完全相等，而非仅“非 PREPARE_ONLY”**。因此任何“只改插件模式、不改执行器模式”的操作都会在点击前被拒。

### 3.3 未构成“需修补缺陷”的差异（记录 + 建议）

| # | 差异/边界 | 影响 | 处置 |
|---|-----------|------|------|
| D1 | 内置执行器模式只在启动/切换/改连接时同步一次，无周期性漂移检测 | 若直接 `POST /api/publish-mode`（不经过客户端）改插件模式，执行器保持旧模式：点击前被拒（安全），但任务 `PUBLISHING→FAILED`（终态），需新建内容 | 文档约束 + 6.2 建议 |
| D2 | 切换模式的 HTTP 4xx（如存在 PREPARED 任务被插件拒绝）与网络失败同处理：执行器停在 PREPARE_ONLY，而插件模式未变 | 链路暂停（安全方向），需重新应用模式 | 文档约束 |
| D3 | 启动同步/改连接后不自动重试，需用户重新应用模式 | 插件尚未就绪时启动客户端 → 整场会话 PREPARE_ONLY | 文档约束 + 6.2 建议 |
| D4 | 独立启动 `desktop/server.py` 时没有“同步通道”，必须 `--mode` 与插件模式完全一致 | 不一致 → 未点击拒绝 + 任务 FAILED | 第 5 节命令显式传入 `--mode POLICY_AUTONOMOUS` |
| D5 | 客户端测试未显式断言“启动同步成功后的执行器 mode/allowPublish” | 覆盖缺口（代码路径简单且已被生命周期测试间接执行） | 6.2 建议补测试 |

- [测试证据与端到端验收](./AUTOPUBLISH_VALIDATION.md)
- [残余风险、附录与真机结果](./AUTOPUBLISH_FINDINGS.md)
