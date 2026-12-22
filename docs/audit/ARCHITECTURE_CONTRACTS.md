# 接口契约与数据结构

[返回总览](./ARCHITECTURE_REVIEW.md)

## 9. 是否稳定公开接口（结论）

上游没有发布任何 API 契约文档或版本化接口，社交链路整体是**内部实现**：

- 对 DSH 的接口只有 `GET /health` 与 `POST /followup`、`/configure`、`/compact`、`/context-maintenance`（`native-context.mjs:476-509`），版本信息仅靠 health 里的标记字符串（`:480`）表达，属于“载荷级版本探测”而非 schema 版本。
- 对微信侧只通过 `version.dll` 自定义路由通信（`wechatagent_hook.cpp:151-253`），没有任何上游稳定性承诺，且依赖微信内部偏移（`offset::send_message` 等，`:38-41`）。
- 因此本项目复用这些能力时必须自行封装边界（见 `REUSE_DECISIONS.md`），不能把它们当稳定依赖直接调用。

## 10. 逐层接口契约表（任务要求维度）

| 层 | 模块/入口 | 输入 | 输出 | 认证 | 失败行为 | 生命周期 | 稳定公开接口？ |
| --- | --- | --- | --- | --- | --- | --- | --- |
| L0 微信客户端 | 外部程序 + `version.dll` 代理 | 注入后的进程内调用 | Hook HTTP | 无（进程内） | DLL 加载失败 → 客户端无发送能力 | 随微信进程 | 否 |
| L1 Hook HTTP | `RegisterWeChatAgentRoutes()`（`wechatagent_hook.cpp:151`） | JSON：`wxidorgid`、`msg`/`sticker` | `{ret,retmsg}` | `Bearer native-token`（64 hex） | 401/409（版本/账号不符）/429（忙）/400（参数） | 进程内 HTTP 线程；`HttpServer::Start` 失败即不可用（`http_server.cpp:22-31`） | 否，本项目自定义路由 |
| L2 数据库读取 | `reader-api.py` `Reader` + `serve()`（`:856`） | 数据库路径、`decryptKey`、白名单 | JSON/SSE | `Bearer reader_token` 或 `access_token` 查询 | 401 / 403（会话未选）/503（`IMAGE_*` 等） | `serve_forever` + poll 线程；退出清理（`:1028-1037`） | 否，内部 API |
| L3 适配器 | `hook-onebot.mjs` `HookOneBot`（`:58`） | SSE 事件、OneBot action | OneBot v11 响应；WS 事件流 | 无（回环）；令牌用于 Hook 调用 | `AdapterError` 码；`retcode:1407`；队列满 `EVENT_QUEUE_FULL` | `start()` 起 2 个循环任务 + 5 s 健康定时器；`stop()` 全部取消（`:528-534`） | 否 |
| L4 Bridge | `social-bridge.js`（`main` 顶层） | `bridge-config.json` + WS 消息 | WS action 响应、`social-messages.json` | 可选 `SOCIAL_ONEBOT_TOKEN`（默认空） | 白名单外记 `denied`；入站异常记 `inbound error` | 常驻进程；3 个 `setInterval`（30 s/60 s/30 s）；信号量收尾（`:97-104`） | 否 |
| L5 决策引擎 | `SocialEngine`（`social-engine.js:87`） | `message` 对象 + 配置 | 决策结果 + 待发回复 | 无（进程内） | 冷却等待、`INVALID_DECISION_FORMAT`、`SENDER_BUSY` 重试、`unconfirmed` | 每会话 running/timers；`stop()` 清全部定时器（`:426`） | 否 |
| L6 模型 RPC | `DshPluginClient`（`plugin-client.js:3`） | `conversationKey`、prompt、metadata | `{text,sessionId}` 或错误 | `Bearer social-dsh-token` | 125 s 超时（图片 +80 s）、`agent_unavailable`、`session_busy` 重试 | 每请求 fetch；DSH 侧 `pending` Map + 120 s 定时器 | 否（仅 health 标记） |
| L7 DSH 会话 | `native-context.mjs` `apply()`（`:93`） | `/followup`、`/configure`、`/compact`、`/context-maintenance` | JSON | `timingSafeEqual` Bearer | 400（非法 key/message 过大）/403（行为变更）/409（账号变化）/502（回合失败）/503 | 插件生命周期 `ctx.effect` 释放（`:598-607`）；会话持久化 `dsh-sessions.json` | 否，内部契约 |
| L8 人格与提示 | `prompt-context.mjs` + `local-policy.mjs` | `state/bridge-config.json`、配置 | `messages` 注入 surface | 本机文件即权限 | `LOCAL_PERSONA_CONFIG_REQUIRED`、403 | 每次 `configure`/`pre-step` 重建 | 否 |
| L9 投递 | `TextDeliveryStore` + `send()`（`hook-onebot.mjs:155`） | 文本/表情、`deliveryId` | `{message_id,receipt:'wechat-server-id',delivered:'database-confirmed'}` | Hook 令牌 + 账号头 | 见 §7 失败表 | 状态文件持久化，进程重启可续 | 否 |
| L10 主动聊天 | `ProactiveEngine`（`proactive-engine.js:35`） | `state/proactive/state.json` + 白名单 | 一次 `send` | 无（进程内） | 失败记 `send_pending`，过期/取消留 notice | 60 s tick；执行锁 `busy` | 否 |
| L11 控制台 | `console-server.mjs` `http.createServer`（`:352`） | 浏览器请求 | 静态页 + JSON | CSRF `X-Console-Token` + Host/Origin | 403/401/404/409/410 | 长驻；`api/quit` 关闭（`:500`） | 否（内部 UI） |

## 11. 关键数据结构（用于下游数据模型设计）

1. **入站缓冲行**（`message-buffer.js:69-77`）：
   `{id, platform, kind, conversation_id, sender_id, conversation_name, sender_name, message_id, self_id, text(≤4000), timestamp, images[{id,kind?}], direct_mention, outgoing, processed, interaction?('pat'), forwardedRecord?, quoteReply?}`；群聊额外 `sender_key`（`sha256('wechat-member:'+wxid)`，`hook-onebot.mjs:427`）。
2. **待发回复**（`message-buffer.js:97-103` + `:12-22`）：
   `{result{decision,text,textParts?,stickerId?}, throughId, message{...}, policyKey, searchKey, deliveryId(64 hex), sending, noticeId, parts[{text|stickerId, deliveryId, state, retryAt?, busyDeadline?, busyAttempts?, receiptChecks?}], deliveryNotice?}`；`parts` 最多 3 段（`:15`）。
3. **投递状态文件**（`text-delivery-store.mjs:12-20`）：
   `{version:1, key(64 hex), deliveryId, account, wxid, text(≤16000 bytes), baseline[localId], startedAt, state(dispatching|accepted|unconfirmed|rejected|confirmed), confirmedAt?, candidateId?, response?, rejection{code,at,nativeRet?,}, firstRejection?}`。
4. **主动聊天作业**（`proactive-engine.js:89-92`）：
   `{id(64 hex, sha256(key\0nextAt\0cycles)), mode(greeting|news|meme), createdAt, expiresAt(≤600000), snapshot(sha256 of last5 ids), personaDigest, evaluating, text?, message?, topicDigest?, noticeId?, dispatching?}`；每聊天历史最多 12 条（`:43,62`）。
5. **DSH 会话映射**（`native-context.mjs:119-134`）：
   `{version:2, conversations{key→sid}, profiles{key→{persona,digest,instructions,instructionsDigest,personaName,conversationName,generation,initializations,compactions,cache[≤20],context,contextAuto,workspaceId,workspacePath,previousSessions[≤20],recovery?}}}`；sid 形如 `social-<32 hex>`（`:29`）。
6. **图片索引**（`reader-api.py:193-196,432-443`）：
   `state/media/index.json` 为 `{image_id(sha256(own_wxid|talker|rawid)) → {talker,localId,serverId,createTime,localType,account,sender}}`，只保留最近 1000 条；解码结果缓存 `state/media/<id>.json`。

## 12. 调用链中值得注意的 5 个实现细节

1. **入站消息不重放历史**：Bridge 只用缓冲里的未处理行（`social-engine.js:163`），DSH 会话自带历史（`docs/DSH_SESSIONS.md:21`）。这意味着一旦缓冲被清空/损坏，模型侧仍有历史，但 Bridge 不会再补发——两份状态不同步是已知设计。
2. **`throughId` 的语义**：它标记“本批已处理到哪一行”，在失败时会保留未处理（`message-buffer.js:122-144`）；模型输出失败时 `markProcessed` 不执行（`social-engine.js:307`），所以未读消息会被重试而不是丢弃。
3. **格式修复是第二次模型调用**，不是本地修补（`decision-format.js:99-114`）；它会消耗额度，且 `docs/IMAGE_INPUT.md:35` 也承认“没有可识别决定会保留未读消息”。
4. **图片卸载是会话事件**：`image/offload` 在轮次结束后追加（`image-input.mjs:57-79`），不是删除附件；后续轮次靠 `offloaded` 标记跳过（`:63`）。
5. **主动聊天与正常回复共用每聊天锁**：`social.withConversationLock()` 在 `withConversationLock()` 内先检查 `running/timers/decisions/pendingReplies/unread`（`social-engine.js:416-424`），任一不满足直接返回 `false`，所以主动聊天不会插进正在回复的会话。
