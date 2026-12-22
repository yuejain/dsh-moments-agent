# 残余风险、附录与真机结果

[返回总览](./AUTOPUBLISH_CHAIN_AUDIT.md)

## 6. 残余风险与建议

### 6.1 已识别残余风险

| # | 风险 | 说明 | 缓解 |
|---|------|------|------|
| R1 | **UNCERTAIN 处理** | 点击后无法核验 → 任务/尝试 UNCERTAIN，自动链路永久停止该内容，只能人工 resolve；不会重复点击 | E2E 前保持微信前台、避免锁屏/弹窗遮挡；发生 UNCERTAIN 立即人工核对，禁止再 publish；`POST /api/uncertain/.../resolve` 或管理页按钮 |
| R2 | **内置客户端 60s 空闲退出** | 浏览器心跳停止 60s 后客户端 shutdown，内置执行器同步退出（`client/server.py:652-661`），自动发送中断 | 长窗口用独立执行器；或保持页面存活 |
| R3 | **模式同步时机/一次性** | 启动、切换、改连接才同步；直接调插件 `/api/publish-mode` 或执行器先于插件启动会导致“插件非 PREPARE_ONLY、执行器 PREPARE_ONLY”的安全停滞 | 只经客户端“应用并同步模式”切模式；E2E 前按 5.1 用 `/health` 核对 mode 相等 |
| R4 | **模式不一致会消耗任务** | publish 请求模式 ≠ 执行器 mode 时执行器未点击但返回 `PUBLISH_MODE_DISABLED`，Publisher 把任务记为 FAILED（终态，不可复用旧内容） | 严格按 5.2 启动；先 `/health` 自检 |
| R5 | **publish 阶段未点击失败也转 FAILED** | 与 prepare 阶段不同（prepare 白名单错误可 QUEUED 重试），publish 阶段非提交失败直接 FAILED（`publisher.ts:495-509`），不自动重试 | 保证执行器/微信稳定；失败需新建内容 |
| R6 | **最小间隔/每日上限在 tick 与 Publisher 之间的竞态** | Publisher 二次校验 `POLICY_DENIED` 时任务已 PREPARED，调度器 +60s 重排但下一 tick 的候选状态检查会放弃条目（`TASK_NOT_APPROVED`），任务停在 PREPARED 需人工处理（单进程内概率极低） | 已由 `effectiveIntervalSeconds` 与到点复检把窗口压到最小；E2E 时放宽限额即可避免 |
| R7 | **真实 prepare 的几何 OCR 稳定性** | live 证据显示粘贴读回反复失败（`CONTENT_CHANGED`），是当前真实 E2E 的头号阻塞点 | 见 0.4/5.5；属 Lead 的 desktop geometry 范畴 |
| R8 | **人类可见副作用** | 真实发布会写入 `published_posts` 并在微信朋友圈产生公开内容，不可撤回 | E2E 前备份 DB、确认任务文案/可见范围（当前 PUBLIC、纯文字）、时间窗内不操作微信 |
| R9 | **版本基线** | geometry 基线仅 4.1.10.27；本机安装的微信为 4.1.15.13，需 `--assume-client-version 4.1.10.27` 才 `supported=true`；升级后需重新验收 | 按 5.2 传入该参数；版本变化后不要直接沿用结论 |
| R10 | **管理令牌/回环限制** | 所有管理调用需 `X-Moments-Token` 且仅 127.0.0.1；E2E 脚本需从 `data/admin-token.txt` 读取，勿写入文档/日志 | 按 5.3/5.4 的命令执行 |

### 6.2 建议（本轮未实施，避免与 Lead 并发编辑冲突）

1. **点击前模式一致性预检**：在 `publish-policy.evaluatePublish` 增加 `desktopHealth.mode === effectivePublishMode(config)` 校验，把“模式不一致”从“点击后 FAILED”提前为“点击前拒绝、任务保持 PREPARED 可修复”。会波及 `tests/helpers/mock.mjs` 的 `MockDesktop.health.mode` 默认值（当前为 PREPARE_ONLY）与多个既有用例，需 Lead 同意后统一改。
2. **客户端切换失败后的自动回读**：`change_publish_mode` 在插件返回明确 HTTP 4xx（插件模式未变）时，可再 GET `/api/publish-mode` 并用该权威模式恢复执行器（网络不确定时仍保持 PREPARE_ONLY），减少“安全停滞”。
3. **启动同步重试/漂移检测**：客户端启动同步失败或运行期检测到 `executor.health.mode != 插件 mode` 时，自动重试一次并提示，而非仅告警。
4. **补一个客户端启动同步测试**：断言 `plugin_mode_request` 成功返回 POLICY_AUTONOMOUS/APPROVAL_REQUIRED/PREPARE_ONLY 时执行器 health 的 `mode/allowPublish` 与之一致，失败时 PREPARE_ONLY（覆盖 D5）。

## 7. 附录

### 7.1 本轮读到的 live 证据（只读）

```powershell
$token = (Get-Content -Raw data\admin-token.txt).Trim()
$h = @{ "X-Moments-Token" = $token }
Invoke-RestMethod http://127.0.0.1:18766/api/publish-mode -Headers $h
Invoke-RestMethod http://127.0.0.1:18766/api/humanize     -Headers $h
Invoke-RestMethod http://127.0.0.1:18766/api/status       -Headers $h
Invoke-RestMethod http://127.0.0.1:18766/api/config       -Headers $h
Invoke-RestMethod "http://127.0.0.1:18766/api/tasks/task_50f23dfa-7c6e-4fce-ba95-d18cf7977e3d" -Headers $h
```

关键返回（摘要）：

- `/api/publish-mode`: `{"mode":"POLICY_AUTONOMOUS","requireApproval":false}`
- `/api/humanize`: `enabled=true, active=true, publishMode=POLICY_AUTONOMOUS`；`config.delaySeconds=[90,900]`、`activeHours=["09:00","12:00"]`、`minIntervalSeconds=3600`、`effectiveIntervalSeconds=10800`、`jitterSeconds=600`、`dailyLimit=2`、`quietHours=["01:00","08:00"]`；`time.localTime="12:44"`、`inActiveHours=false`；`lastAction.code=OUTSIDE_ACTIVE_HOURS`、`nextEligibleAt=2026-10-26T01:00:00Z`
- `/api/status`: `killSwitch=false, paused=false, scheduleEnabled=true`；唯一未结束任务 `task_50f23dfa-… state=READY_TO_PUBLISH`，`contentHash=b5a5a579…65c28`、`assetManifestHash=9b5f45c…bf8b`、`accountId` 已绑定、`approvalId=null`；执行器 `desktopExecutor.status=unavailable`（离线）
- `/api/health` counts：`CANCELLED=5, EXPIRED=6, FAILED=7, READY_TO_PUBLISH=1`
- 网络：`127.0.0.1:5031`（Reader）、`127.0.0.1:30001`（Hook）监听；`18765` 无监听；微信进程运行且有主窗口“微信”

### 7.2 历史真实 prepare 失败证据（来自 `data/desktop/executor.log`，非本轮产生）

```
2026-10-25T12:26:16 桌面执行器初始化 ... mode=PREPARE_ONLY allowPublish=false driver=geometry assumedClientVersion=4.1.10.27
2026-10-25T12:27:37 收到 prepare 请求 attemptId=att_102a5e52-8b18-4015-a3c6-246d5ab56d83
2026-10-25T12:27:49 几何驱动已打开朋友圈纯文字编辑器（attempt=1）
2026-10-25T12:28:31 准备失败 ... errorCode=CONTENT_CHANGED message=粘贴后 OCR 读回正文与预期不一致，已停止操作（未点击发表）
```

对应任务 `task_3473694a-cf53-494c-b9f8-7680cbb8d0c0`：`state=FAILED, errorCode=CONTENT_CHANGED`，attempt `att_102a5e52-… state=FAILED`。2026-10-24 另有 7 次同类失败（日志合计 8 次）。**结论：真实性 prepare 尚未通过，自动链路的政策/状态机部分已就绪，GUI/OCR 部分是当前唯一阻塞点。**

### 7.3 相关文件索引

- 新增测试：`tests/integration/autonomous-publish.test.mjs`
- 发布：`src/publishing/publisher.ts`、`publish-policy.ts`、`humanize-policy.ts`、`humanize-scheduler.ts`
- 组装/状态：`src/runtime.ts`、`src/domain/state-machine.ts`、`src/storage/store.ts`
- 管理：`src/admin/server.ts`、`client/server.py`、`client/web/app.js`
- 执行器：`desktop/server.py`、`desktop/config.py`、`desktop/moments_editor.py`、`desktop/geometry_driver.py`
- 既有文档：`docs/QUIET_AUTONOMOUS_PUBLISHING.md`、`docs/audit/THREE_PUBLISH_MODES_2026-10-24.md`、`docs/audit/VERIFICATION_ROUND5.md`、`docs/architecture/desktop-executor-protocol.md`
---

## 附：2026-10-25 真机 E2E 结果（Lead 执行，本审计之后）

本文第 5 节列出的两个硬阻塞已在同日晚间解除并完成现场验收：

1. 几何执行器阻塞由 Lead 的 geometry 修复解决（物理像素窗口归一化 + 屏幕捕获 + PerMonitorV2 DPI 感知 + 非管理员同完整性输入），见 `docs/audit/GEOMETRY_DPI_1_1_9.md`。
2. activeHours 由 `POST /api/automation` 临时放宽（scheduleEnabled=false、全天活跃、0 延迟/抖动/间隔），E2E 完成后已恢复所有者原配置。
3. 结果：任务 `task_50f23dfa-7c6e-4fce-ba95-d18cf7977e3d` 由 humanize tick 自动排期 → 自动 prepare → 自动点击发表 → 朋友圈 OCR 核验成功；任务 `PUBLISHED`、尝试 `VERIFIED`、`approvalId=null`、`published_posts` 新增 1 条。
4. 现场时间线、证据截图与恢复记录见 `docs/audit/AUTO_PUBLISH_LIVE_1_1_9.md`。本文的链路/门禁分析与 mock 测试结论与真机行为一致。
