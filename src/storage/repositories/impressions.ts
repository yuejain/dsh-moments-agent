import { MomentsError } from '../../domain/result.js';
import type { MemberImpressionRecord } from '../../domain/types.js';
import type { StoreContext } from './connection.js';
import type { MemberImpressionInput } from './records.js';
import { mapMemberImpression, num } from './rows.js';
import { storeTimestamp } from './tasks.js';

export function upsertMemberImpression(ctx: StoreContext, input: MemberImpressionInput): MemberImpressionRecord {
  ctx.driver
    .prepare(
      `INSERT INTO member_impressions (impression_id, conversation_key, member_ref, alias, display_name, summary,
          traits, topics, style, confidence, evidence_count, status, source, first_seen_at, last_seen_at,
          updated_at, expires_at)
         VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
         ON CONFLICT(conversation_key, member_ref) DO UPDATE SET alias = excluded.alias,
           display_name = excluded.display_name, summary = excluded.summary, traits = excluded.traits,
           topics = excluded.topics, style = excluded.style, confidence = excluded.confidence,
           evidence_count = excluded.evidence_count, status = excluded.status, source = excluded.source,
           last_seen_at = excluded.last_seen_at, updated_at = excluded.updated_at, expires_at = excluded.expires_at`,
    )
    .run(
      input.impressionId,
      input.conversationKey,
      input.memberRef,
      input.alias,
      input.displayName,
      input.summary,
      JSON.stringify(input.traits),
      JSON.stringify(input.topics),
      input.style,
      input.confidence,
      input.evidenceCount,
      input.status,
      input.source,
      input.firstSeenAt,
      input.lastSeenAt,
      input.updatedAt,
      input.expiresAt,
    );
  const row = ctx.driver
    .prepare('SELECT * FROM member_impressions WHERE conversation_key = ? AND member_ref = ?')
    .get(input.conversationKey, input.memberRef);
  if (row === undefined) throw new MomentsError('INTERNAL_ERROR', '人物印象写入失败');
  return mapMemberImpression(row);
}

export function getMemberImpression(ctx: StoreContext, impressionId: string): MemberImpressionRecord | undefined {
  const row = ctx.driver.prepare('SELECT * FROM member_impressions WHERE impression_id = ?').get(impressionId);
  return row === undefined ? undefined : mapMemberImpression(row);
}

export function listMemberImpressions(ctx: StoreContext,
  conversationKey?: string,
  limit = 200,
  options: { includeExpired?: boolean; nowIso?: string; } = {},
): MemberImpressionRecord[] {
  const nowIso = options.nowIso ?? storeTimestamp(ctx);
  const capped = Math.min(Math.max(limit, 1), 500);
  const clauses: string[] = [];
  const params: unknown[] = [];
  if (conversationKey !== undefined) {
    clauses.push('conversation_key = ?');
    params.push(conversationKey);
  }
  if (options.includeExpired !== true) {
    clauses.push('expires_at >= ?');
    params.push(nowIso);
  }
  const where = clauses.length === 0 ? '' : ` WHERE ${clauses.join(' AND ')}`;
  return ctx.driver
    .prepare(`SELECT * FROM member_impressions${where} ORDER BY updated_at DESC LIMIT ?`)
    .all(...params, capped)
    .map((row) => mapMemberImpression(row));
}

/** 按证据条数取头部成员，用于匿名提示词摘要。 */
export function listTopMemberImpressions(ctx: StoreContext, nowIso: string, limit = 8): MemberImpressionRecord[] {
  return ctx.driver
    .prepare(
      `SELECT * FROM member_impressions WHERE expires_at >= ?
         ORDER BY evidence_count DESC, confidence DESC LIMIT ?`,
    )
    .all(nowIso, Math.min(Math.max(limit, 1), 50))
    .map((row) => mapMemberImpression(row));
}

export function countMemberImpressions(ctx: StoreContext, conversationKey?: string): number {
  const row = conversationKey === undefined
    ? ctx.driver.prepare('SELECT COUNT(*) AS n FROM member_impressions').get()
    : ctx.driver
      .prepare('SELECT COUNT(*) AS n FROM member_impressions WHERE conversation_key = ?')
      .get(conversationKey);
  return row === undefined ? 0 : num(row, 'n');
}

export function chatMemoryCounts(ctx: StoreContext): { conversations: number; messages: number; members: number; } {
  const row = ctx.driver
    .prepare(
      `SELECT (SELECT COUNT(*) FROM chat_conversations) AS conversations,
                (SELECT COUNT(*) FROM chat_messages) AS messages,
                (SELECT COUNT(*) FROM member_impressions) AS members`,
    )
    .get();
  return { conversations: num(row ?? {}, 'conversations'), messages: num(row ?? {}, 'messages'), members: num(row ?? {}, 'members') };
}

export function purgeChatMemory(ctx: StoreContext): void {
  ctx.tx.run(() => {
    ctx.driver.prepare('DELETE FROM chat_messages').run();
    ctx.driver.prepare('DELETE FROM member_impressions').run();
    ctx.driver.prepare('DELETE FROM chat_conversations').run();
  });
}
