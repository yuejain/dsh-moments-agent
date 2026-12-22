import { parseConfig, type MomentsConfig } from '../config.js';
import { MomentsError } from '../domain/result.js';
import type {
  ChatMemorySettingsView,
  ChatSyncResult,
  MemberImpressionPatch,
  MemberImpressionRecord,
} from '../domain/types.js';
import type { RuntimeContext } from './bootstrap.js';
import { iso } from './policy.js';

export function updateChatMemorySettings(ctx: RuntimeContext, input: Record<string, unknown>): ChatMemorySettingsView {
  const allowed = [
    'enabled',
    'includePrivate',
    'conversations',
    'syncIntervalMinutes',
    'maxMessagesPerConversation',
    'retentionDays',
    'impressionTtlDays',
    'maxMembersPerConversation',
    'anonymizeInPrompts',
    'useLlmExtraction',
  ];
  if (Object.keys(input).some((key) => !allowed.includes(key))) {
    throw new MomentsError('INVALID_INPUT', '社交记忆设置只允许修改指定的字段');
  }
  let validated: MomentsConfig;
  try {
    validated = parseConfig({
      ...ctx.deps.config,
      chatMemory: { ...ctx.deps.config.chatMemory, ...input },
    });
  } catch (error) {
    if (!(error instanceof MomentsError)) throw error;
    throw new MomentsError('INVALID_INPUT', error.message, { cause: error });
  }
  ctx.deps.store.runInTransaction(() => {
    ctx.deps.store.setSetting('chat_memory_config', JSON.stringify(validated.chatMemory));
    ctx.deps.store.appendAudit({
      at: iso(ctx),
      actor: 'owner',
      action: 'chat_memory_settings_changed',
      taskId: null,
      previousState: null,
      nextState: null,
      reason: '所有者修改社交记忆设置',
      metadata: {
        enabled: validated.chatMemory.enabled,
        includePrivate: validated.chatMemory.includePrivate,
        retentionDays: validated.chatMemory.retentionDays,
      },
    });
  });
  ctx.deps.config.chatMemory = validated.chatMemory;
  return validated.chatMemory;
}

export async function syncChatMemory(ctx: RuntimeContext): Promise<ChatSyncResult> {
  const result = await ctx.chatMemory.sync({ force: true });
  ctx.deps.store.appendAudit({
    at: iso(ctx),
    actor: 'owner',
    action: 'chat_memory_sync_requested',
    taskId: null,
    previousState: null,
    nextState: null,
    reason: '所有者或 Agent 请求同步社交记忆',
    metadata: {
      conversations: result.conversations,
      newMessages: result.newMessages,
      impressionsUpdated: result.impressionsUpdated,
    },
  });
  return result;
}

export function updateChatMemberImpression(ctx: RuntimeContext,
  impressionId: string,
  input: Record<string, unknown>,
  actor: 'owner' | 'agent' = 'owner',
): MemberImpressionRecord {
  if (!ctx.deps.config.chatMemory.enabled) {
    throw new MomentsError('CHAT_MEMORY_DISABLED', '社交记忆未启用（chatMemory.enabled=false）');
  }
  const patch = normalizeImpressionPatch(input, actor);
  const updated = ctx.chatMemory.updateMember(impressionId, patch, actor);
  ctx.deps.store.appendAudit({
    at: iso(ctx),
    actor,
    action: 'chat_member_impression_updated',
    taskId: null,
    previousState: null,
    nextState: null,
    reason: actor === 'owner' ? '所有者修正人物印象' : 'Agent 追加人物观察',
    metadata: { impressionId: updated.impressionId, fields: Object.keys(patch) },
  });
  return updated;
}

export function deleteChatMemberImpression(ctx: RuntimeContext, impressionId: string): void {
  ctx.chatMemory.deleteMember(impressionId);
  ctx.deps.store.appendAudit({
    at: iso(ctx),
    actor: 'owner',
    action: 'chat_member_impression_deleted',
    taskId: null,
    previousState: null,
    nextState: null,
    reason: '所有者删除人物印象',
    metadata: { impressionId },
  });
}

export function purgeChatConversation(ctx: RuntimeContext, conversationKey: string): { messages: number; members: number; } {
  const removed = ctx.chatMemory.purgeConversation(conversationKey);
  ctx.deps.store.appendAudit({
    at: iso(ctx),
    actor: 'owner',
    action: 'chat_conversation_purged',
    taskId: null,
    previousState: null,
    nextState: null,
    reason: '所有者清除社交记忆会话',
    metadata: { conversationKey, ...removed },
  });
  return removed;
}

export function normalizeImpressionPatch(input: Record<string, unknown>,
  actor: 'owner' | 'agent',
): MemberImpressionPatch {
  const allowed = actor === 'owner'
    ? ['alias', 'summary', 'traits', 'topics', 'style', 'status']
    : ['summary', 'traits', 'topics', 'style'];
  if (Object.keys(input).some((key) => !allowed.includes(key))) {
    throw new MomentsError(
      'INVALID_INPUT',
      actor === 'owner' ? '人物印象只允许修改别名、摘要、标签、话题、风格、状态' : 'Agent 只能追加摘要、标签、话题、风格',
    );
  }
  const patch: {
    alias?: string;
    summary?: string;
    traits?: readonly string[];
    topics?: readonly string[];
    style?: string;
    status?: MemberImpressionRecord['status'];
  } = {};
  if (input.alias !== undefined) {
    if (typeof input.alias !== 'string' || !/^[\u4e00-\u9fa5A-Za-z0-9_]{1,8}$/.test(input.alias.trim())) {
      throw new MomentsError('INVALID_INPUT', '别名只能是 1~8 个中文/字母/数字/下划线');
    }
    patch.alias = input.alias.trim();
  }
  if (input.summary !== undefined) {
    if (typeof input.summary !== 'string' || input.summary.trim() === '' || input.summary.length > 300) {
      throw new MomentsError('INVALID_INPUT', '印象摘要必须是非空字符串，最多 300 字');
    }
    patch.summary = input.summary.trim();
  }
  if (input.style !== undefined) {
    if (typeof input.style !== 'string' || input.style.length > 120) {
      throw new MomentsError('INVALID_INPUT', '说话风格最多 120 字');
    }
    patch.style = input.style.trim();
  }
  if (input.traits !== undefined) {
    if (!Array.isArray(input.traits) || input.traits.length > 6 ||
      input.traits.some((item) => typeof item !== 'string' || item.trim() === '' || item.trim().length > 12)) {
      throw new MomentsError('INVALID_INPUT', '标签最多 6 个，每个不超过 12 字');
    }
    patch.traits = (input.traits as string[]).map((item) => item.trim());
  }
  if (input.topics !== undefined) {
    if (!Array.isArray(input.topics) || input.topics.length > 8 ||
      input.topics.some((item) => typeof item !== 'string' || item.trim() === '' || item.trim().length > 16)) {
      throw new MomentsError('INVALID_INPUT', '话题最多 8 个，每个不超过 16 字');
    }
    patch.topics = (input.topics as string[]).map((item) => item.trim());
  }
  if (input.status !== undefined) {
    if (input.status !== 'new' && input.status !== 'observed' && input.status !== 'owner_edited') {
      throw new MomentsError('INVALID_INPUT', '人物印象状态无效');
    }
    patch.status = input.status;
  }
  return patch;
}
