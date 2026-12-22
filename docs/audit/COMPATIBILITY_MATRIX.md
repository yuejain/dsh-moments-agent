# COMPATIBILITY_MATRIX.md — DSH 0.2.1-rc.3 兼容性矩阵（Phase 0）

> **基线更新（2026-10-25）**：已安装并正在运行的桌面版为 **0.2.1-rc.3**（`D:\dsh`，build `be72761e`）。
> Phase 0 原文按 rc.2 编写，作为历史证据保留（正文未改）；rc.3 复核结论见文末
> [§9](#9-2026-10-25-rc3-复核) 与 [DSH_0_2_1_RC3_COMPAT.md](DSH_0_2_1_RC3_COMPAT.md)。

- 基线：已安装 DeepSeek Harness 桌面版 **0.2.1-rc.3**（`D:\dsh`；Phase 0 编写时为 rc.2），Host 内 `@deepseek-ai/cordis` **4.0.5**，`schemastery` 3.18.5，profile `C:\Users\<user>\.dsh\profiles\desktop`。
- 证据优先级：① 已安装 Host 的 `cordis_inspect_query` 实时契约；② 已安装包源码（profile `node_modules`、asar 内 `read`）；③ upstream `dsh-v0.2.1-rc.2`（`687f282e`）源码（rc.2 对照基线）；④ 本次实测命令。
- 状态词定义：
  - `VERIFIED`：接口/文件/行为在本次审计中被实际读取或实测确认。**接口契约验证不等于本插件注册行为已验证**，逐项注明验证范围。
  - `COMPATIBLE_WITH_ADAPTER`：需要本项目写适配层/包装代码才能满足目标，底层能力存在。
  - `EXPERIMENTAL`：能力存在但未在本目标环境走通完整业务路径，或依赖实验性特性。
  - `UNSUPPORTED`：明确不具备该能力（含源码级证据）。
  - `NOT_TESTED`：因权限/环境限制本次未验证，**不得**视为可用。

## 1. 插件装载与入口形式

| # | 能力项 | 状态 | 证据（路径 + 接口/命令） | 风险 | 解决方式 |
|---|---|---|---|---|---|
| 1.1 | `apply(ctx, config)` 函数插件入口 | VERIFIED | 已装样例 `C:\Users\<user>\.dsh\profiles\desktop\node_modules\dsh-posterflow-ai\lib\index.js:210` `function apply(ctx, config)`，`:244` 导出 `apply, inject, name`；文档 `app.asar\dsh\node_modules\@deepseek-ai\dsh-agent-preset\skills\cordis-plugin-development\references\host-plugin.md:57-64` 明确三种入口：`export function apply(ctx, config)` + 可选 `export const inject/Config`，或 default 导出 Service 类 | 混用入口形式会导致 loader 报错 | 固定用 `apply + inject + Config` 三件套；不要 default 导出类 |
| 1.2 | `export const inject` 声明依赖 | VERIFIED | posterflow `lib/index.js:121-123`（`const name`、`const inject = []`）；`@deepseek-ai/dsh-subagent-codex/lib/types/index.d.ts:11-12` `export declare const name = "subagent-codex"; export declare const inject: string[]`；Cordis `vendor/cordis/src/registry.ts:19-24`（`Inject` 类型）、`:100-111`（`Plugin.Base.inject`） | 声明了未挂载服务会永久 pending，插件不激活且无显式报错 | 只声明硬依赖；可选服务用 `ctx.get('svc')` + undefined 判空（posterflow 的 `webServer` 即此模式，`:218-222`） |
| 1.3 | `export const Config`（schemastery） | VERIFIED | posterflow `lib/index.js:139-148` `const Config = z.object({ targetUrl: z.string().default(...), ... })`；subagent-codex `lib/types/index.d.ts:14-29` `export interface Config` + `export declare const Config: z<Config>`；实时投影见 `cordis_inspect_query(host, Config, listConfigs, entry="include:subagent-codex")` 返回完整 JSON Schema（含 `default`、`$defs/loaderExpression`） | schema 与 patch 配置不一致时行加载失败；`config` 整行替换不深合并 | 在 patch 中只写需要覆盖的字段；用 `Config.listConfigs` 核对投影；敏感开关默认关闭 |
| 1.4 | `ctx.effect(callback, label?)` | VERIFIED | `vendor/cordis/src/fiber.ts:402-418`：`effect(execute: () => SyncEffect, label?: string): Disposable<Promise<void>>` / 异步重载；posterflow `:223`、`:236` 用 `ctx.effect(() => webServer.register(...))` 注册路由 | 清理函数未返回会泄漏注册 | 所有注册（route/tool/listener）包在 `ctx.effect` 内并返回 disposer |
| 1.5 | `ctx.on(event, listener, options?)` | VERIFIED | `vendor/cordis/src/events.ts:277-302`：`on(name: string \| symbol, listener: (...args) => any, options?: boolean \| EventOptions)`；事件模式由 `cordis_inspect_query(host, Event)` 实时列出（`emit` / `serial` / `parallel` / `waterfall` / `bail`） | waterfall 监听器不调用 `next()` 会截断整条链 | 监听 waterfall 事件必须 `return next()`；用 `Event` inspect 核对签名 |
| 1.6 | `ctx.plugin(plugin, config?)` | VERIFIED | `vendor/cordis/src/registry.ts:293-335`：`inject(inject, callback)` 与 `plugin(plugin, config?)`，返回可 await 的 fiber；注释说明返回 disposer/awaitable | 误传非法插件立即抛错；fiber 未 await 时错误时机不确定 | 需要错误隔离时 `await ctx.plugin(...)`；不要拿 `ctx.plugin` 做热替换 |
| 1.7 | `ctx.inject(deps, callback)` | VERIFIED | `registry.ts:300-302`：`inject(inject: Inject, callback: Plugin.Function<void>)` = `plugin({ inject, apply: callback, name: callback.name })`；依赖就绪后才启动 | 依赖永不到达时永不执行（无超时） | 对可选能力改 `ctx.get`；对必须能力在 `inject` 中声明并接受"不满足就不激活" |

## 2. 工具与运行时扩展点

### 2.1 `ctx.tools`（已安装 dsh-tools 0.2.1-rc.2）

| # | 能力项 | 状态 | 证据 | 风险 | 解决方式 |
|---|---|---|---|---|---|
| 2.1 | `ctx.tools.register(definition: ToolDefinition): () => void` | **VERIFIED（接口）** | `cordis_inspect_query(host, Service, listService, service="tools")` 返回精确契约；活体 `Tool.listTools` 返回 40+ 已注册工具（`read/write/edit/pwsh/terminal_*/schedule_*/subagent_codex/...`），证明注册管线在运行 | 本 Phase 禁止安装插件，**"本插件自定义 tool 被模型看到"未实测** | 实现后用独立 bundle 安装并在 `Tool.listTools` 中确认名字出现 |
| 2.2 | `ToolDefinition` 字段 | VERIFIED（接口） | 同 2.1，精确声明：`interface ToolDefinition extends ToolSchema { readonly output: ToolOutputDefinition; execute(args: unknown, exec: ToolRunContext): Promise<unknown>; projectContent?(...); finalizeContent?(...); timeoutMs?: number; isConcurrencySafe?(args: unknown): boolean; presentCall?(args): ToolCallView \| undefined; presentResult?(args, result: ToolResult): ToolResultView \| undefined }`；`ToolSchema { deferLoading?: true; name: string; description: string; parameters: Record<string, unknown> }`；`ToolOutputDefinition { readonly schema: JsonSchemaNode; render(args: unknown, value: JsonValue): ContentBlock[]; presentationMeta?(...) }`；`ToolRunContext extends ToolExecution { deferContext(context: UserMessage): void; concludeTurn(): void }` | `parameters` 是普通 JSON Schema 对象（非 zod）；`output.render` 返回 `ContentBlock[]`，写错会导致结果展示为空 | 用最小骨架（见 PHASE0_GATE §2）先注册一个 echo 工具验证；`output.schema` 与 `render` 必须同时提供 |
| 2.3 | `ctx.tools.guard(guard: ToolGuard): () => void` | VERIFIED（接口） | `ToolGuard = (execution: Readonly<ToolExecution>) => string \| undefined`；在 `tools/pre-execute` waterfall 之后执行，返回字符串即拒绝；plain ctx 全局、`agent.ctx` 仅该 agent | **guard 拒绝路径未实测**；顺序/作用域易误用 | 安全开关（如"禁止自动发布"）用 guard 兜底；并配 `tools/pre-execute` waterfall 记录原因 |
| 2.4 | `ctx.tools.restrict(filter: ToolRestriction): () => void` | VERIFIED（接口） | `ToolRestriction { readonly allow?: readonly string[]; readonly deny?: readonly string[] }`；空过滤器/未知名字/保留 `run_code` 会失败；restriction 之间取交集 | 作用于全局工具；对作用域内注册的工具无效 | preset 内最小权限用 `restrict({ allow: [...] })`；不依赖它隐藏插件私有工具 |
| 2.5 | `ctx.tools.presentAs(mode)` / `schemas` / `get` / `execute` | VERIFIED（接口） | 同一契约：`presentAs(mode: 'native' \| 'ptc')`、`schemas(scope?)`、`get(name, scope?)`、`execute(exec)` | 直接 `execute` 会绕过 agent 级策略 | 不要自己调 `ctx.tools.execute` 走业务；让模型/调用方走统一管线 |

### 2.2 定时与调度

| # | 能力项 | 状态 | 证据 | 风险 | 解决方式 |
|---|---|---|---|---|---|
| 2.6 | `ctx.timer.timeout` / `interval` | VERIFIED（接口） | `Service.listService(timer)`：`timeout(callback, delay): () => void`、`timeout(delay): Promise<void>`、`interval(callback, delay): () => void`、`interval(delay): AsyncIterableIterator<void>`、`throttle/debounce`；Host 配置中有 `include:timer`（`cordis-plugin-timer`）行 | 长延时 timer 在 Host 重启后丢失（非持久化） | 跨重启需求用 `ctx.schedule`；timer 只做进程内节流/超时 |
| 2.7 | `ctx.schedule`（持久化提醒） | VERIFIED（接口） | `Service.listService(schedule)`：`create(sessionId, ScheduleCreateRequest, signal?): Promise<ScheduleRecord>`、`list(request)`、`catalog()`、`history(request)`、`delete(request)`、`update(request)`；工具 `schedule_create/list/update/delete` 在活体 `Tool.listTools` 中可见；服务 JSDoc 说明投递仅在 `ctx.sessions.flush()` 有持久化监听时提交 | **委派子代理（delegated subagent）会话无法创建提醒**：本次实测 `schedule_create` 返回 `{"code":"subagent_session","message":"A delegated subagent cannot use reminders."}`；后台唤醒的完整"到点唤醒"链路未实测（本审计禁止长期留下提醒） | 调度必须由**根会话**（或 Host 侧服务）执行，不能在 teammate/subagent 会话内创建；投递目标固定绑定创建时的 sessionId |
| 2.8 | `ctx.schedule` 时间选择器 | VERIFIED（接口） | `ScheduleCreateRequest { prompt; title; after_seconds?; at?; every_seconds?; daily?; weekly?; cron? }`；记录联合类型 `After/At/Every/Daily/Weekly/CronScheduleRecord`；错误码含 `not_future`、`frequency_too_high`、`time_out_of_range`、`invalid_time_zone` | title 缺失/空白/超长直接 `invalid_prompt`；频率过高拒绝 | 业务层先做校验与预算（每日上限/静默时段），不要让模型直接乱传 cron |

### 2.3 LLM

| # | 能力项 | 状态 | 证据 | 风险 | 解决方式 |
|---|---|---|---|---|---|
| 2.9 | `ctx.llm.stream(options: GenerateOptions): AsyncIterable<StreamChunk>` | VERIFIED（接口） | `Service.listService(llm)` 精确签名；`GenerateOptions { provider; model; reasoningEffort?; messages: RequestMessage[]; system?; tools?: ToolSchema[]; toolHistory?; temperature?; maxTokens?; stop?; signal?; sessionId?; purpose?: 'compaction' \| 'session-title' }`；`StreamChunk` = `block-start \| text-delta \| reasoning-delta \| tool-call-delta \| block-end \| usage \| finish` 联合 | 文本生成本身未在本插件内实测；`provider="deepseek-account"` 依赖已登录账户（profile patch 已配 deepseek-account/deepseek-flash）；流式错误以终态 `finish.error/aborted` 出现而非抛出 | 业务里做"收集 text-delta 直到 finish"的包装；配超时 AbortController；图像生成不要走 ctx.llm（见 3.4） |
| 2.10 | `llm/stream` waterfall | VERIFIED（接口） | `Event.listEvents`：`'llm/stream'(this: LlmRuntime, options: GenerateOptions, next: () => AsyncIterable<StreamChunk>): AsyncIterable<StreamChunk>` | 监听器不 `next()` 会吞掉所有模型调用 | 只在确有路由/录制需求时挂；默认不改 |

### 2.4 存储、系统提示、审批、文件、子进程

| # | 能力项 | 状态 | 证据 | 风险 | 解决方式 |
|---|---|---|---|---|---|
| 2.11 | `ctx.storage` | VERIFIED（接口） | `Service.listService(storage)`：`readonly backend: BackendRegistry`、`mount(form, facility): () => void`、`form(form)`；`StorageBackend { kv?: KvFacet; close() }`、`KvUnit.loadAll/putRecord/deleteRecord/setGlobal/close`；Host 有 `include:storage-json`、`include:storage-domain` 行 | `StorageForms` 为空接口，具体 form 由 domain 插件扩展；直接依赖 `ctx.storage.kv` 属于绕过 domain 语义 | 业务状态优先用 `storageDomain.open(spec)`；小配置可用 `storage-json` 路径（需再核对具体 form 名） |
| 2.12 | `ctx.systemPrompt` | VERIFIED（接口） | `Service.listService(systemPrompt)`：`section(section: PromptSection): () => void`、`context(context: PromptContext): () => void`、`tools(provider)`、`variable(name, provider)`、`suppressRuntimeContext()`、`refreshContext(assembly, context?)`、`assemble(context?)`；`Event.listEvents` 有 `'system-prompt/assemble'` waterfall | section/context 顺序由 order 决定，乱序会导致人格提示词被系统段覆盖 | persona 用 preset 的 `@deepseek-ai/dsh-persona`（prefix/complete/includeRuntimeContext，见 3.1 样例）；动态上下文用 `ctx.systemPrompt.context` 并设 order |
| 2.13 | `ctx.approval` | VERIFIED（接口） | `Service.listService(approval)`：`setPolicy(agent, policy: 'ask' \| 'never'): void`、`request(req: ApprovalRequest): Promise<ApprovalOutcome>`、`overrideOf(session)`；`ApprovalOutcome = 'allowed-once' \| 'rejected' \| 'cancelled' \| 'unavailable'`；`ApprovalRequest { agent; toolName; callId?; reason?; signal?; displayReason? }`；要求有打开的 turn，否则 reject | 本次会话 approval prompts 被禁用（自动拒绝），`request()` 实际会走 `unavailable`；插件不能自行"批准" | 发布类动作必须设计为显式人工审批（Web UI/独立确认通道），不能用 approval 服务兜底自动放行 |
| 2.14 | `ctx.fs` | VERIFIED（接口） | `Service.listService(fs)`：`resolve(path, opts?): Promise<FsTarget>`、`processPath(target)`、`fileUrl`、`contains`、`stat/lstat/readText/streamText/readBytes/readByteRange/listDir`、`writeText(target, content, expected?, signal?, sandboxPolicy?)`、`editText(...)`；`FsTarget { targetKey; displayPath }`；`SandboxExecutionPolicy { mode: 'read-only' \| 'workspace-write' \| 'danger-full-access'; workspaceRoot; sessionId? }`；Host 有 `include:fs-sandbox` 行 | 必须用 `fs.resolve` 得到 target，不能自己拼 OS 路径再当 target；写受 sandboxPolicy 限制（本会话 workspace-write） | 所有读写走 `ctx.fs`；跨进程边界用 `processPath(target)` |
| 2.15 | `ctx.subprocess` | VERIFIED（接口） | `Service.listService(subprocess)`：`resolveExecutable(command, env?, signal?)`、`terminalEnvironment(signal?)`、`spawn(spec: SubprocessSpawnSpec): SubprocessHandle`、`spawnTerminal(spec)`；`SubprocessSpawnSpec { argv; cwd; stdio; graceMs; signal?; env? }`；`SubprocessHandle { stdin/stdout/stderr/control; collected; done; terminate(); waitForExit(signal?) }` | Windows 下 argv 需要是真实可执行文件路径；`cwd` 必须存在；收集模式有 `maxBytes` 截断与 spill 文件 | 桌面执行器走 `spawn` + `collected` 读输出；长进程用 `listen` 流 + `terminate`；Python 路径用自带 3.12.14 绝对路径 |
| 2.16 | `ctx.subagents` | VERIFIED（接口） | `Service.listService(subagents)`：`registerProvider(provider): () => void`、`getProvider(name)`、`list()`、`startActivation(...)`、`sendMessage(sender, targetId, content, options)`、`interrupt(targetSessionId, authority)`、`listChildren/listDescendants`、`prompt/interruptByParent`（@Remote） | 深度与生命周期由 provider 决定；本地 in-process 与 Codex 行为不同 | 需要可控子任务用 `subagent_fork`/`subagent` 工具；需要 Codex 用 3.x；不要在插件里重复实现 |

- [会话、插件安装与平台兼容性](./COMPATIBILITY_PLATFORM.md)
