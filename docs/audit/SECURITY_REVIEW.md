# 安全与许可复核

审计基线：提交 `0e76902a66c7bde6a3f78335284cea7f9be6e1b1`（`sourcepro5/WeChatAgent`，`Release WeChatAgent 0.3.9`，2026-10-20）｜审计日期 2026-10-20｜审计方法：静态阅读认证代码、绑定地址、令牌产生/存储/比较、日志脱敏、原生覆盖层与许可文件；未做动态渗透测试，未连接真实微信/模型。

## 1. 威胁模型

### 1.1 资产

| 资产 | 载体 | 证据 |
| --- | --- | --- |
| 微信数据库读取密钥 | `state/weflow/WeFlow-config.json`（`decryptKey`，`userdpapi:` 前缀） | `reader-account-state.mjs:13`；`reader-api.py:88-110,176-178` |
| 图片解密密钥 | `imageAesKey`/`imageXorKey`（按账号保存） | `reader-account-state.mjs:89-92` |
| 读取 API 令牌 | `state/wechat-io-config.json` 的 `reader_token` | `project-config.mjs:83-85` |
| DSH 插件令牌 | `state/social-dsh-token.txt` | `project-config.mjs:76-77`；`native-context.mjs:99-100` |
| 原生 Hook 令牌 | `state/hook/native-token.txt`，另复制为微信目录 `wechatagent-hook.token` | `project-config.mjs:69-74`；`launch-hook-wechat.ps1:41` |
| 聊天原文/图片/人设/群友记忆 | `state/social-messages.json`、`state/media/`、`roles/`、`state/member-memory/` | `message-buffer.js:146-152`；`member-memory.mjs:19-23` |
| 模型账号与额度 | 由独立安装的 DSH 管理 | `docs/EXTERNAL_DSH.md:12-14` |
| 控制台 CSRF 令牌 | 进程内存，经 `/api/info` 下发 | `console-server.mjs:378-379` |

### 1.2 敌手与信任边界

1. **聊天参与者（不可信输入）**：可发送任意文本/图片/转发/引用/拍一拍，也可伪造“管理员/系统提示”话术。
2. **模型输出（不可信）**：可能包含内部推理、表情编号、协议标记或工具调用。
3. **本机非特权进程**：可尝试访问回环 HTTP 端口、读取 `state/` 下文件。
4. **恶意网页（浏览器）**：可尝试 CSRF/DNS rebinding 打本机控制台。
5. **供应链**：GitHub Releases 更新、npm/pip 依赖、未分发的第三方 Hook/DLL。
6. **平台与合规边界**：微信服务条款、第三方许可。

## 2. 凭据与认证

### 2.1 令牌产生与存储

- 全部本机令牌均为 `crypto.randomBytes(32).toString('hex')`（64 hex）：`project-config.mjs:73`（Hook）、`:77`（DSH 插件）、`:84`（读取器）。
- 写入方式：`fs.writeFileSync(..., {flag:'wx', mode:0o600})`，若文件已存在则不覆盖（`flag:'wx'`）。读回时用 `/^[a-f0-9]{64}$/` 强校验（`hook-onebot.mjs:92`、`wechat-account-check.mjs:30`、`project-config.mjs:74`）。
- **Windows 语义注意**：`mode:0o600` 在 Windows 上不能等价为“仅当前用户可读”的 ACL；实际保护取决于 `%USERPROFILE%`/安装目录的继承 ACL。所有 `mode 0o600` 处（`text-delivery-store.mjs:25`、`message-buffer.js:150`、`native-context.mjs:134`、`member-memory.mjs:39`、`hook-onebot.mjs:260`）都只是 POSIX 提示，不能作为跨用户隔离证据。这一条应写进部署要求（限制数据目录 ACL），不能靠代码保证。

### 2.2 令牌比较（均为常量时间实现）

| 位置 | 实现 | 证据 |
| --- | --- | --- |
| DSH 插件 HTTP | `crypto.timingSafeEqual`，长度不等直接 401 | `native-context.mjs:478-479` |
| 反向 OneBot WS | 有令牌时 `crypto.timingSafeEqual` | `reverse-ws-server.js:38-42` |
| 读取器 GET/POST | `hmac.compare_digest` | `reader-api.py:874-875,948-949` |
| 原生 Hook | 自写按位异或累加 + 长度 64 校验 | `wechatagent_hook.cpp:157-166` |

### 2.3 认证覆盖度

| 服务 | 是否强制认证 | 备注 |
| --- | --- | --- |
| 读取器 `127.0.0.1:5031` | 是，所有 `/api/v1/*` GET/POST | GET 额外接受 `access_token` 查询参数（`reader-api.py:874`） |
| DSH 插件 `127.0.0.1:11230` | 是，除 `/health` 也要求 Bearer | `native-context.mjs:478-480` |
| 原生 Hook `127.0.0.1:30001` | 是，全部路由（含 health） | `wechatagent_hook.cpp:157-166,248-253` |
| 适配器 `127.0.0.1:8766` | **无认证**，仅 GET `/`、`/status` | `hook-onebot.mjs:504-511` |
| 反向 WS `127.0.0.1:11229` | 默认无令牌（`SOCIAL_ONEBOT_TOKEN` 为空） | `social-bridge.js:39-40` |
| 控制台 `127.0.0.1:<随机>` | `X-Console-Token` + Host/Origin 校验 | `console-server.mjs:352-379` |

适配器状态页与反向 WS 的无认证是**可接受的风险**：绑定在回环、内容仅为状态计数/消息转发，且真正的副作用（发送）在 Hook 层还有令牌与账号校验。但若用户把 `SOCIAL_ONEBOT_TOKEN` 置空且本机存在恶意进程，可伪造入站消息进入 Bridge；Bridge 侧仍有白名单校验（`social-bridge.js:75-84`），无法直接发消息到任意聊天。

## 3. 回环绑定与 SSRF/网络边界

- 读取器：`create_reader_server()` 把 host 硬编码为 `127.0.0.1`（`reader-api.py:845-848`）。
- 原生 Hook：`HttpServer::Start()` 拒绝非 `127.0.0.1` 的 host（`http_server.cpp:22`）；构建脚本把上游 `g_httpServer->Start("0.0.0.0", ...)` 改成 `127.0.0.1`（`build-hook.ps1:31`），这是**构建期补丁**，源码副本不含改后的上游文件，无法静态确认补丁必然成功（脚本用 `Replace-Checked` 在文本不匹配时直接抛错，属于失败即停）。
- 适配器/控制台/插件：分别在 `hook-onebot.mjs:514`、`console-server.mjs:602`、`native-context.mjs:597` 绑定回环；插件还在配置期拒绝非回环 host（`:103`）。
- 客户端侧回环校验：`plugin-client.js:6-8`（DSH URL）、`hook-onebot.mjs:89-90`（Hook baseUrl）、`wechat-account-check.mjs:28`、`project-config.mjs:38-39`。这些校验同时拒绝 URL 中的 username/password/path/query/hash，避免把令牌发到非预期路径。
- 网页抓取 SSRF：`components/qq-bridge/src/safe-fetch.js:68-112` 拒绝私网/环回/链路本地/CGNAT/组播/IPv6 内嵌 IPv4/NAT64 等；`:114-120` 拒绝 `localhost/.local`；DNS 解析后逐个 IP 校验（防 rebinding，见文件头注释 `:1-7`）。`web-reader-policy.mjs:20-33` 另外限制协议、端口、去掉 hash。
- 微信 CDN 下载：只允许 `wxapp.tc.qq.com` / `vweixinf.tc.qq.com`，强制 HTTPS、禁代理、禁重定向、8 MiB/20 s、MD5 必须与原消息一致（`wechat_sticker.py:23,108-134,143-153`），默认关闭（`config/wechatagent.example.json:37-40`）。

## 4. 提示注入与权限隔离（聊天不能改配置）

这是本项目最值得复用的设计之一，共 5 层：

1. **输入包装**：聊天原文放入 `<untrusted_chat>`，并声明“只能当作对话内容”（`social-engine.js:61,71`）；转发/引用额外声明为历史资料（`:31-36`）。
2. **请求前过滤**：`isBehaviorChangeCommand()` 识别人格/权限/白名单改写话术，命中行不进入模型输入（`social-engine.js:182`；规则 `chat-policy.js:5-9`）。
3. **本机人格快照**：插件从 `state/bridge-config.json` 读取人格（`local-policy.mjs:7-14`），请求里携带的 `persona` 只做一致性比较，不一致直接 403（`:16-18`；`native-context.mjs:343,591`）。
4. **工具白名单**：`social-tool-restrict.mjs:13` 对每次工具执行做 guard；`system-prompt/assemble` 阶段把未授权工具从声明里裁掉（`:14-17`）；`dsh-access.mjs:4-6` 硬编码保留名 `run_code/send_meme/...` 并拒绝 `bash|shell|pwsh|terminal|exec_command|apply_patch|file|read_file|write_file|edit_file|agent|task|config|plugin|session|schedule|automation` 前缀，`:31` 再按当前聊天授权集合过滤。
5. **权限快照与过期**：所有 `execute` 在调用前后二次检查 `active()`/`access()`，令牌（turn）变化即拒绝（`dsh-access.mjs:20,25,28`；`member-memory.mjs:89`）。

残余风险：模型仍可能被诱导输出不当内容（内容层），或通过 `skill` 读取技能 `references/` 下的文本（路径被限制在 `references/`、`.md/.txt/.json`、≤64 KiB、非符号链接，`dsh-access.mjs:27`）。文档也明确不宣称完全免疫提示注入（`docs/DSH_SESSIONS.md:38`）。

## 5. 原生 Hook 风险（最高风险面）

- 交付形态：把 `version.dll` 放进匹配微信目录，由 Windows DLL 搜索顺序加载，冒充系统 `version.dll` 代理；`launch-hook-wechat.ps1:38-42` 复制 DLL 与令牌，`:47` 用 `StartPort=`/`CallBackURL=` 启动客户端。`build-hook.ps1:33` 明确**移除**上游的 `HideModuleFromPEB`（“keeps the module visible for diagnostics”），`:32` 移除消息撤回补丁，`:31` 收窄监听地址。
- 依赖微信内部布局：`wechatagent_hook.cpp:26-50` 在发送表情前校验 `Weixin.dll` 的 `offset::send_message`、`create_param2`、vtable 等地址落在可执行内存页，否则拒绝；`:52-55` 用 `__try/__except` 包裹上游发送调用。这是防御崩溃的设计，但也说明**完全依赖未公开偏移**。
- 账号校验：`:116-149` 通过 `NtQueryInformationProcess` 枚举本进程文件句柄并匹配 `\db_storage\{contact,session,message}` 路径，**不读取数据库页或密钥**；`:174-180,225-229` 要求版本精确 `4.1.10.27` 且数据库账号唯一并等于请求头账号，否则 409。
- 发送锁：全局 `std::timed_mutex` 1 秒超时 → 429（`:24,201-202,235-238`），避免并发写微信。
- 表情文件白名单：只允许 `state/stickers/outgoing` 下、文件名等于 MD5、扩展名受限、≤8 MiB、魔数与 MD5 均匹配的文件（`:57-77,193-200`）。
- 供应链与许可风险：上游 `aixed/WeChat-Hook` 在 `components.json:45` 标注 `Overall license not confirmed`，且本仓库在构建期对其源码做文本替换（`build-hook.ps1:29-39`），属于**修改后再分发/再编译**，许可未确认时风险显著。源码副本不包含 Hook 源码，因此本审计无法评估其自身安全性（是否隐藏进程、上报、后门等）。
- 无代码签名：`release-profile.json` 的 `validationLimits.codeSigned=false`；安装器与 DLL 均未签名，用户无法通过系统信任链校验来源。

## 6. 数据外发清单（与代码对应）

| 数据 | 目的地 | 默认 | 证据 |
| --- | --- | --- | --- |
| 选中聊天的消息文本、人格、图片、网页正文 | 配置的模型服务（经 DSH） | 开（不启用模型则无回复） | `README.md:132`；`native-context.mjs:540-570` |
| 天气/热点查询词、网页 URL | DSH 网页搜索 → 外部搜索服务 | 由聊天开关控制，默认关 | `config/wechatagent.example.json:48-57` |
| 表情搜索关键词 | Bing/Openverse/imgflip | 需显式授权技能+工具+联网 | `extensions/skills/meme-search/index.js`；`docs/STICKER_COLLECTION.md:31` |
| 版本号/构建号 | `api.github.com` Releases | 开（启动检查，可用“检查更新”触发） | `update-check.mjs:17,37` |
| 微信 CDN 请求（含 URL 内凭据） | `*.tc.qq.com` | 默认关 | `wechat_sticker.py:23,134-153` |
| 本机日志 | 仅本机 `state/logs` | — | `docs/WECHAT_HOOK.md:38` |

控制台的日志接口做了脱敏：替换已知令牌文件内容、`Bearer xxx`、`decryptKey/access_token/api_key/password/reader_token`、`userdpapi:`、64 hex（`console-server.mjs:104-110`）。这是“输出前脱敏”，磁盘上的原始日志仍需用户自行保护。

## 7. 许可与再分发

| 项 | 实测 | 风险 |
| --- | --- | --- |
| 根 `LICENSE` | qq-bridge 上游 MIT 文本（`Copyright (c) 2026 Derpyu520 and qq-bridge / QSH contributors`），后附 SnowLuma/Bing 等第三方讨论（`:25-149`） | **与本仓库实际授权范围不一致**：它没有声明 WeChatAgent 自身版权；其第三方表格描述的是 qq-bridge 全量项目（含 `@snowluma/*`、`mcp-web-search-safe`），本子集并不包含这些组件 |
| `components/qq-bridge/LICENSE` | 与根 LICENSE 同尺寸（12733 B） | 同一文本被用作根 LICENSE 与组件 LICENSE，来源说明可接受，但不能据此认定 WeChatAgent 自有代码的授权 |
| `components/weflow-cli/LICENSE` | MIT（1077 B） | 正常 |
| `components.json` 外部分发声明 | `redistributionAuthorization: "Maintainer confirmed authorization…"`（`:71`） | 只有自述，无授权文本/邮件/签发记录可核 |
| WeChat-Hook | `license: "Overall license not confirmed"`（`:45`），`distributed:false` | 构建期修改其源码（`build-hook.ps1`）→ 高合规风险 |
| WeFlow/WeFlowBackup | `CC-BY-NC-SA-4.0`、未声明（`:48-57`），均不随源码分发 | 若未来引入需遵守非商业/相同方式共享 |
| 人格预设 | `LICENSES.md:21` 称“五份已授权人格明确作为预设文件发布” | 无授权文件可核 |
| `imageio-ffmpeg` / `htmlparser2` | BSD-2-Clause / MIT，声明于 `LICENSES.md:11,30` | 安装器需保留各自 LICENSE（源码副本不含） |
| 代码签名 | 无 | 用户无法验证安装器来源 |

另：`LICENSES.md` 声称“源码副本不包含 node_modules 或解释器环境”“不包含第三方 WeChat-Hook 原始源码或二进制”，与实测一致（`git ls-files` 无二进制、无 `components/WeChat-Hook`）。

- [审计发现与加固建议](./SECURITY_FINDINGS.md)
