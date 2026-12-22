/**
 * 社交记忆服务：群聊 / 私聊 → 匿名人物印象 → 朋友圈弱参考。
 *
 * 隐私边界（硬约束）：
 * - 真实昵称 / wxid / 原始会话名只保存在本机数据库与本机所有者视图；
 *   模型提示词只出现 `群聊A` / `群友B` / `对方` 这类匿名别名；
 * - 聊天正文入库前经 `redactChatText` 脱敏，且总是用 `wrapUntrusted` 包裹后送模型；
 * - 模型输出（印象字段）重新校验结构、剥离 URL、扫描注入，再经本地泄漏门禁；
 * - 日志与错误只记录标签、计数、错误码，不写聊天内容 / 昵称。
 *
 * 失败降级：
 * - `enabled=false` 时 `sync` 抛 CHAT_MEMORY_DISABLED，`maybeAutoSync` 静默返回；
 * - WeChatAgent 不可用：同步整体失败（WECHAT_UNAVAILABLE），自动同步只记日志；
 * - 单个会话读取 / 处理失败：记入 `skipped` 并继续，不影响其它会话；
 * - LLM 提炼失败：保留已有印象，本次只入库消息，记入 `errors`。
 */

import type {
  ChatMemoryAgentView,
  ChatMemoryView,
  ChatSyncResult,
  MemberImpressionPatch,
  MemberImpressionRecord,
} from '../domain/types.js';
import { ChatMemoryContext } from './chat/context.js';
import type { ChatMemoryServiceDeps, ChatSyncOptions } from './chat/contracts.js';
import { deleteMember, purgeConversation, updateMember } from './chat/impressions.js';
import { composeBrief, ideaSignals } from './chat/signals.js';
import { maybeAutoSync, sync } from './chat/sync.js';
import { agentView, view } from './chat/views.js';

export class ChatMemoryService {
  private readonly context: ChatMemoryContext;

  constructor(deps: ChatMemoryServiceDeps) {
    this.context = new ChatMemoryContext(this, deps);
  }

  enabled(): boolean {
    return this.context.config().enabled;
  }

  sync(options: ChatSyncOptions = {}): Promise<ChatSyncResult> {
    return sync(this.context, options);
  }

  /** 自动同步：未启用 / 未配置微信 / 未到间隔时直接返回，任何错误只记日志。 */
  maybeAutoSync(): Promise<void> {
    return maybeAutoSync(this.context);
  }


  /** 所有者视图：含真实昵称，只允许本机管理面使用。 */
  view(): ChatMemoryView {
    return view(this.context);
  }

  /** Agent 视图：只有会话标签、别名、摘要/标签/话题，不含真实昵称、wxid 与聊天原文。 */
  agentView(): ChatMemoryAgentView {
    return agentView(this.context);
  }

  updateMember(
    impressionId: string,
    patch: MemberImpressionPatch,
    actor: 'owner' | 'agent',
  ): MemberImpressionRecord {
    return updateMember(this.context, impressionId, patch, actor);
  }

  deleteMember(impressionId: string): void {
    return deleteMember(this.context, impressionId);
  }

  purgeConversation(conversationKey: string): { messages: number; members: number; } {
    return purgeConversation(this.context, conversationKey);
  }

  purgeAll(): void {
    this.context.store.purgeChatMemory();
  }


  /** 匿名聊天信号（≤4 条）：只用会话标签 + 活跃度/氛围 + 话题/标签。 */
  ideaSignals(now: Date = this.context.clock()): string[] {
    return ideaSignals(this.context, now);
  }

  /** 匿名社交氛围 + 人物印象（≤2000 字），供文案创作弱参考。 */
  composeBrief(now: Date = this.context.clock()): string {
    return composeBrief(this.context, now);
  }

  /** 硬门禁：内容含真实昵称 / 聊天原文片段 / 隐私信息时抛 CHAT_PRIVACY_LEAK。 */
  assertNoLeak(text: string, where: string): void {
    this.context.guard.assertNoLeak(text, where);
  }
}

export type { ChatMemoryServiceDeps, ChatSyncOptions } from './chat/contracts.js';
export { chatConversationKey, chatMemberRef, chatMessageId } from './chat/identity.js';
