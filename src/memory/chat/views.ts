import type { ChatMemoryConfig } from '../../config.js';
import type {
  ChatMemoryAgentConversationView,
  ChatMemoryAgentView,
  ChatMemorySettingsView,
  ChatMemoryStats,
  ChatMemoryView,
} from '../../domain/types.js';
import type { ChatMemoryContext } from './context.js';
import { MAX_MEMBER_SCAN } from './limits.js';
import { leakContext, sanitizeAgentBrief } from './privacy.js';


/** 所有者视图：含真实昵称，只允许本机管理面使用。 */
export function view(ctx: ChatMemoryContext): ChatMemoryView {
  const config = ctx.config();
  const nowIso = ctx.clock().toISOString();
  const conversations = ctx.store.listChatConversations().map((conversation) => ({
    conversation,
    members: ctx.store.listMemberImpressions(conversation.conversationKey, MAX_MEMBER_SCAN, { nowIso }),
  }));
  return {
    enabled: config.enabled,
    settings: settingsView(config),
    stats: memoryStats(ctx),
    conversations,
  };
}

/** Agent 视图：只有会话标签、别名、摘要/标签/话题，不含真实昵称、wxid 与聊天原文。 */
export function agentView(ctx: ChatMemoryContext): ChatMemoryAgentView {
  const config = ctx.config();
  const stats = memoryStats(ctx);
  if (!config.enabled) {
    return { enabled: false, stats, conversations: [], signals: [] };
  }
  const now = ctx.clock();
  const nowIso = now.toISOString();
  const context = leakContext(ctx);
  const conversations: ChatMemoryAgentConversationView[] = [];
  for (const conversation of ctx.store.listChatConversations({ enabledOnly: true })) {
    const members = ctx.store
      .listMemberImpressions(conversation.conversationKey, MAX_MEMBER_SCAN, { nowIso })
      .slice(0, config.maxMembersPerConversation)
      .map((member) => ({
        impressionId: member.impressionId,
        ...sanitizeAgentBrief(ctx,
          {
            alias: member.alias,
            summary: member.summary,
            traits: member.traits,
            topics: member.topics,
            style: member.style,
          },
          context,
          member.impressionId,
        ),
        confidence: member.confidence,
        evidenceCount: member.evidenceCount,
        status: member.status,
      }));
    conversations.push({
      conversationKey: conversation.conversationKey,
      label: conversation.label,
      kind: conversation.kind,
      lastSyncedAt: conversation.lastSyncedAt,
      members,
    });
  }
  return { enabled: true, stats, conversations, signals: ctx.api.ideaSignals(now) };
}

export function settingsView(config: ChatMemoryConfig): ChatMemorySettingsView {
  return {
    enabled: config.enabled,
    includePrivate: config.includePrivate,
    conversations: [...config.conversations],
    syncIntervalMinutes: config.syncIntervalMinutes,
    maxMessagesPerConversation: config.maxMessagesPerConversation,
    retentionDays: config.retentionDays,
    impressionTtlDays: config.impressionTtlDays,
    maxMembersPerConversation: config.maxMembersPerConversation,
    anonymizeInPrompts: config.anonymizeInPrompts,
    useLlmExtraction: config.useLlmExtraction,
  };
}

export function memoryStats(ctx: ChatMemoryContext): ChatMemoryStats {
  const counts = ctx.store.chatMemoryCounts();
  let lastSyncedAt: string | null = null;
  for (const conversation of ctx.store.listChatConversations()) {
    if (conversation.lastSyncedAt === null) continue;
    if (lastSyncedAt === null || conversation.lastSyncedAt > lastSyncedAt) {
      lastSyncedAt = conversation.lastSyncedAt;
    }
  }
  return { ...counts, lastSyncedAt };
}

export function latestSyncedAt(ctx: ChatMemoryContext): string | null {
  let latest: string | null = null;
  for (const conversation of ctx.store.listChatConversations()) {
    if (conversation.lastSyncedAt === null) continue;
    if (latest === null || conversation.lastSyncedAt > latest) latest = conversation.lastSyncedAt;
  }
  return latest;
}
