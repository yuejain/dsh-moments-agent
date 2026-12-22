import { MomentsError } from '../../domain/result.js';
import type { ChatConversationRecord, ChatMessageRecord } from '../../domain/types.js';
import type { StoreContext } from './connection.js';
import type { ChatConversationInput, ChatMessageInput } from './records.js';
import { mapChatConversation, mapChatMessage, num } from './rows.js';
import { storeTimestamp } from './tasks.js';

export function upsertChatConversation(ctx: StoreContext, input: ChatConversationInput): ChatConversationRecord {
  const at = storeTimestamp(ctx);
  ctx.driver
    .prepare(
      `INSERT INTO chat_conversations (conversation_key, kind, label, display_name, talker, account_id, enabled,
          last_synced_at, last_message_at, created_at, updated_at)
         VALUES (?, ?, ?, ?, ?, ?, ?, NULL, NULL, ?, ?)
         ON CONFLICT(conversation_key) DO UPDATE SET kind = excluded.kind, label = excluded.label,
           display_name = excluded.display_name, talker = excluded.talker, account_id = excluded.account_id,
           enabled = excluded.enabled, updated_at = excluded.updated_at`,
    )
    .run(
      input.conversationKey,
      input.kind,
      input.label,
      input.displayName,
      input.talker,
      input.accountId,
      input.enabled === false ? 0 : 1,
      at,
      at,
    );
  return ctx.api.requireChatConversation(input.conversationKey);
}

export function listChatConversations(ctx: StoreContext, options: { enabledOnly?: boolean; } = {}): ChatConversationRecord[] {
  const sql = options.enabledOnly === true
    ? 'SELECT * FROM chat_conversations WHERE enabled = 1 ORDER BY updated_at DESC'
    : 'SELECT * FROM chat_conversations ORDER BY updated_at DESC';
  return ctx.driver.prepare(sql).all().map((row) => mapChatConversation(row));
}

export function getChatConversation(ctx: StoreContext, conversationKey: string): ChatConversationRecord | undefined {
  const row = ctx.driver.prepare('SELECT * FROM chat_conversations WHERE conversation_key = ?').get(conversationKey);
  return row === undefined ? undefined : mapChatConversation(row);
}

export function requireChatConversation(ctx: StoreContext, conversationKey: string): ChatConversationRecord {
  const conversation = ctx.api.getChatConversation(conversationKey);
  if (conversation === undefined) throw new MomentsError('NOT_FOUND', '会话不存在');
  return conversation;
}

export function markChatConversationSynced(ctx: StoreContext, conversationKey: string, lastSyncedAt: string, lastMessageAt: string | null): void {
  ctx.driver
    .prepare(
      `UPDATE chat_conversations SET last_synced_at = ?, last_message_at = COALESCE(?, last_message_at),
           updated_at = ? WHERE conversation_key = ?`,
    )
    .run(lastSyncedAt, lastMessageAt, storeTimestamp(ctx), conversationKey);
}

export function deleteChatConversation(ctx: StoreContext, conversationKey: string): void {
  ctx.tx.run(() => {
    ctx.driver.prepare('DELETE FROM chat_messages WHERE conversation_key = ?').run(conversationKey);
    ctx.driver.prepare('DELETE FROM member_impressions WHERE conversation_key = ?').run(conversationKey);
    ctx.driver.prepare('DELETE FROM chat_conversations WHERE conversation_key = ?').run(conversationKey);
  });
}

/** 幂等入库；返回新增条数（重复 message_id 被忽略）。 */
export function insertChatMessages(ctx: StoreContext, messages: readonly ChatMessageInput[]): number {
  if (messages.length === 0) return 0;
  return ctx.tx.run(() => {
    const statement = ctx.driver.prepare(
      `INSERT OR IGNORE INTO chat_messages (message_id, conversation_key, member_ref, sender_name, text,
          sent_at, is_self, ingested_at, expires_at) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)`,
    );
    let inserted = 0;
    for (const message of messages) {
      inserted += statement.run(
        message.messageId,
        message.conversationKey,
        message.memberRef,
        message.senderName,
        message.text,
        message.sentAt,
        message.isSelf ? 1 : 0,
        message.ingestedAt,
        message.expiresAt,
      ).changes;
    }
    return inserted;
  });
}

/** 最近消息在前；提炼时由调用方按时间升序重排。 */
export function listChatMessages(ctx: StoreContext, conversationKey: string, limit = 500): ChatMessageRecord[] {
  return ctx.driver
    .prepare('SELECT * FROM chat_messages WHERE conversation_key = ? ORDER BY sent_at DESC, message_id DESC LIMIT ?')
    .all(conversationKey, Math.min(Math.max(limit, 1), 1000))
    .map((row) => mapChatMessage(row));
}

/** 最近入库消息（跨会话，最多 2000 条），供泄漏门禁的统一上下文使用。 */
export function listRecentChatMessages(ctx: StoreContext, limit = 1000): ChatMessageRecord[] {
  return ctx.driver
    .prepare('SELECT * FROM chat_messages ORDER BY ingested_at DESC, message_id DESC LIMIT ?')
    .all(Math.min(Math.max(limit, 1), 2000))
    .map((row) => mapChatMessage(row));
}

export function countChatMessages(ctx: StoreContext, conversationKey?: string): number {
  const row = conversationKey === undefined
    ? ctx.driver.prepare('SELECT COUNT(*) AS n FROM chat_messages').get()
    : ctx.driver.prepare('SELECT COUNT(*) AS n FROM chat_messages WHERE conversation_key = ?').get(conversationKey);
  return row === undefined ? 0 : num(row, 'n');
}
