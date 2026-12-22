import type { WechatChatMessage, WechatConversation } from '../../adapters/types.js';
import { MomentsError } from '../../domain/result.js';
import type { ChatConversationRecord, ChatSyncResult, ChatSyncSkip } from '../../domain/types.js';
import type { ChatMessageInput } from '../../storage/store.js';
import { allocateConversationLabel } from '../alias.js';
import { addDaysIso } from '../merge.js';
import { redactChatText } from '../redaction.js';
import type { ChatMemoryContext } from './context.js';
import type { ChatSyncOptions } from './contracts.js';
import { updateConversationImpressions } from './extraction.js';
import { chatConversationKey, chatMemberRef, chatMessageId } from './identity.js';
import { MAX_CONVERSATIONS } from './limits.js';
import { countEvidence, errorCodeOf, matchesWhitelist, normalizeIso } from './normalization.js';
import { cleanupExpired } from './privacy.js';
import { latestSyncedAt } from './views.js';

export async function sync(ctx: ChatMemoryContext, options: ChatSyncOptions = {}): Promise<ChatSyncResult> {
  const config = ctx.config();
  if (!config.enabled) {
    throw new MomentsError('CHAT_MEMORY_DISABLED', '社交记忆未启用（chatMemory.enabled=false）');
  }
  const wechat = ctx.wechat();
  if (wechat === null) {
    throw new MomentsError('WECHAT_UNAVAILABLE', '微信读取通道不可用，无法同步社交记忆', { retryable: true });
  }

  const now = ctx.clock();
  const nowIso = now.toISOString();
  const skipped: ChatSyncSkip[] = [];
  const errors: string[] = [];
  let conversations = 0;
  let newMessages = 0;
  let impressionsUpdated = 0;

  const pruned = cleanupExpired(ctx, nowIso);
  if (pruned > 0) ctx.logger.debug('社交记忆已清理过期数据', { removed: pruned });

  let account: { accountId: string; ownWxid: string; } | null;
  try {
    account = await wechat.getAccount();
  } catch (error) {
    throw new MomentsError('WECHAT_UNAVAILABLE', '微信账号读取失败，无法同步社交记忆', {
      retryable: true,
      cause: error,
    });
  }
  if (account === null) {
    throw new MomentsError('WECHAT_ACCOUNT_NOT_VERIFIED', '微信账号未验证，无法同步社交记忆');
  }
  const accountId = account.accountId;

  let upstream: readonly WechatConversation[];
  try {
    upstream = await wechat.listConversations(MAX_CONVERSATIONS);
  } catch (error) {
    throw new MomentsError('WECHAT_UNAVAILABLE', '读取微信会话列表失败，无法同步社交记忆', {
      retryable: true,
      cause: error,
    });
  }

  const storedConversations = ctx.store.listChatConversations();
  const known = new Map(storedConversations.map((conversation) => [conversation.conversationKey, conversation]));
  const usedLabels = storedConversations.map((conversation) => conversation.label);
  const requestedKeys = options.conversationKeys === undefined ? null : new Set(options.conversationKeys);

  for (const remote of upstream.slice(0, MAX_CONVERSATIONS)) {
    const conversationKey = chatConversationKey(accountId, remote.talker);
    const existingConversation = known.get(conversationKey);
    if (!matchesWhitelist(config.conversations, remote.displayName, conversationKey)) {
      skipped.push({
        label: existingConversation?.label ?? '未匹配白名单的会话',
        reason: '不在 chatMemory.conversations 白名单内',
      });
      continue;
    }
    if (requestedKeys !== null && !requestedKeys.has(conversationKey)) {
      skipped.push({
        label: existingConversation?.label ?? '未指定的会话',
        reason: '不在本次同步范围内',
      });
      continue;
    }

    const label = existingConversation?.label ?? allocateConversationLabel(remote.kind, usedLabels);
    const enabled = remote.kind === 'private' ? config.includePrivate : true;
    let stored: ChatConversationRecord;
    try {
      stored = ctx.store.upsertChatConversation({
        conversationKey,
        kind: remote.kind,
        label,
        displayName: remote.displayName,
        talker: remote.talker,
        accountId,
        enabled,
      });
    } catch (error) {
      skipped.push({ label, reason: '会话入库失败' });
      ctx.logger.warn('社交记忆会话入库失败', { label, errorCode: errorCodeOf(error) });
      continue;
    }
    usedLabels.push(stored.label);
    known.set(conversationKey, stored);

    if (!enabled) {
      skipped.push({ label: stored.label, reason: '私聊未开启（chatMemory.includePrivate=false）' });
      continue;
    }

    let fetched: readonly WechatChatMessage[];
    try {
      fetched = await wechat.listConversationMessages(remote.talker, config.maxMessagesPerConversation);
    } catch (error) {
      skipped.push({ label: stored.label, reason: '读取会话消息失败' });
      ctx.logger.warn('社交记忆读取会话消息失败', { label: stored.label, errorCode: errorCodeOf(error) });
      continue;
    }

    try {
      const prepared = fetched
        .map((message) => prepareMessage(ctx, stored, message, now))
        .filter((message): message is ChatMessageInput => message !== null);
      conversations += 1;

      const previousIds = new Set(
        ctx.store
          .listChatMessages(stored.conversationKey, config.maxMessagesPerConversation)
          .map((message) => message.messageId),
      );
      const newOnes = prepared.filter((message) => !previousIds.has(message.messageId));
      const inserted = ctx.store.insertChatMessages(prepared);
      newMessages += inserted;

      if (inserted > 0) {
        const evidence = countEvidence(newOnes);
        impressionsUpdated += await updateConversationImpressions(ctx, stored, evidence, now, errors, config);
      }

      const lastMessageAt = prepared.reduce<string | null>(
        (latest, message) => (latest === null || message.sentAt > latest ? message.sentAt : latest),
        null,
      );
      ctx.store.markChatConversationSynced(stored.conversationKey, nowIso, lastMessageAt);
    } catch (error) {
      skipped.push({ label: stored.label, reason: '会话数据处理失败' });
      ctx.logger.warn('社交记忆会话数据处理失败', {
        label: stored.label,
        errorCode: errorCodeOf(error),
      });
    }
  }

  const result: ChatSyncResult = { conversations, newMessages, impressionsUpdated, skipped, errors };

  try {
    ctx.store.appendAudit({
      at: nowIso,
      actor: 'agent',
      action: 'chat_memory_synced',
      taskId: null,
      previousState: null,
      nextState: null,
      reason: '社交记忆同步完成',
      metadata: {
        conversations,
        newMessages,
        impressionsUpdated,
        skipped: skipped.length,
        errors: errors.length,
        pruned,
      },
    });
  } catch (error) {
    ctx.logger.warn('社交记忆同步审计写入失败', { errorCode: errorCodeOf(error) });
  }

  return result;
}

/** 自动同步：未启用 / 未配置微信 / 未到间隔时直接返回，任何错误只记日志。 */
export async function maybeAutoSync(ctx: ChatMemoryContext): Promise<void> {
  try {
    const config = ctx.config();
    if (!config.enabled) return;
    if (ctx.wechat() === null) return;
    const now = ctx.clock();
    const lastSyncedAt = latestSyncedAt(ctx);
    if (lastSyncedAt !== null) {
      const elapsed = now.getTime() - Date.parse(lastSyncedAt);
      if (Number.isFinite(elapsed) && elapsed < config.syncIntervalMinutes * 60 * 1000) return;
    }
    await ctx.api.sync();
  } catch (error) {
    ctx.logger.warn('社交记忆自动同步失败', { errorCode: errorCodeOf(error) });
  }
}

export function prepareMessage(ctx: ChatMemoryContext,
  conversation: ChatConversationRecord,
  message: WechatChatMessage,
  now: Date,
): ChatMessageInput | null {
  const text = redactChatText(typeof message.text === 'string' ? message.text : '');
  if (text === '') return null;
  const sentAt = normalizeIso(message.sentAt);
  if (sentAt === null) return null;
  const expiresAt = addDaysIso(now, ctx.config().retentionDays);
  return {
    messageId: chatMessageId(conversation.conversationKey, String(message.messageId)),
    conversationKey: conversation.conversationKey,
    memberRef: chatMemberRef(conversation.talker, typeof message.senderWxid === 'string' ? message.senderWxid : ''),
    senderName: typeof message.senderName === 'string' ? message.senderName.trim().slice(0, 64) : '',
    text,
    sentAt,
    isSelf: message.isSelf === true,
    ingestedAt: now.toISOString(),
    expiresAt,
  };
}
