import { MomentsError } from '../../domain/result.js';
import type { MemberImpressionPatch, MemberImpressionRecord } from '../../domain/types.js';
import type { MemberImpressionInput } from '../../storage/store.js';
import { addDaysIso } from '../merge.js';
import type { ChatMemoryContext } from './context.js';
import { MAX_MEMBER_SCAN } from './limits.js';
import {
  arraysEqual,
  normalizeAliasInput,
  normalizeEvidenceCount,
  normalizeStatus,
  normalizeStringArray,
  normalizeTextInput,
  sanitizeAgentText,
  sanitizeAgentTopics,
  sanitizeAgentTraits,
} from './normalization.js';
import { findLeak } from './privacy.js';

export function updateMember(ctx: ChatMemoryContext,
  impressionId: string,
  patch: MemberImpressionPatch,
  actor: 'owner' | 'agent',
): MemberImpressionRecord {
  if (!ctx.config().enabled) {
    throw new MomentsError('CHAT_MEMORY_DISABLED', '社交记忆未启用（chatMemory.enabled=false）');
  }
  const existing = ctx.store.getMemberImpression(impressionId);
  if (existing === undefined) throw new MomentsError('NOT_FOUND', '人物印象不存在');
  const now = ctx.clock();
  const nowIso = now.toISOString();
  const expiresAt = addDaysIso(now, ctx.config().impressionTtlDays);

  const updated =
    actor === 'owner'
      ? buildOwnerUpdate(ctx, existing, patch, nowIso, expiresAt)
      : buildAgentUpdate(ctx, existing, patch, nowIso, expiresAt);
  if (updated === null) return existing;
  return ctx.store.upsertMemberImpression(updated);
}

export function deleteMember(ctx: ChatMemoryContext, impressionId: string): void {
  const existing = ctx.store.getMemberImpression(impressionId);
  if (existing === undefined) throw new MomentsError('NOT_FOUND', '人物印象不存在');
  ctx.store.deleteMemberImpression(impressionId);
}

export function purgeConversation(ctx: ChatMemoryContext, conversationKey: string): { messages: number; members: number; } {
  const messages = ctx.store.countChatMessages(conversationKey);
  const members = ctx.store.countMemberImpressions(conversationKey);
  ctx.store.deleteChatConversation(conversationKey);
  return { messages, members };
}

export function buildOwnerUpdate(ctx: ChatMemoryContext,
  existing: MemberImpressionRecord,
  patch: MemberImpressionPatch,
  nowIso: string,
  expiresAt: string,
): MemberImpressionInput | null {
  let alias = existing.alias;
  let summary = existing.summary;
  let traits = [...existing.traits];
  let topics = [...existing.topics];
  let style = existing.style;
  let status = existing.status;
  let evidenceCount = existing.evidenceCount;
  let changed = false;

  if (patch.alias !== undefined) {
    const value = normalizeAliasInput(patch.alias);
    if (value !== existing.alias) {
      assertAliasAvailable(ctx, existing, value);
      alias = value;
      changed = true;
    }
  }
  if (patch.summary !== undefined) {
    const value = normalizeTextInput(patch.summary, 300, '印象摘要', false);
    if (value !== summary) {
      summary = value;
      changed = true;
    }
  }
  if (patch.style !== undefined) {
    const value = normalizeTextInput(patch.style, 120, '说话风格', true);
    if (value !== style) {
      style = value;
      changed = true;
    }
  }
  if (patch.traits !== undefined) {
    const value = normalizeStringArray(patch.traits, 6, 12, '标签');
    if (!arraysEqual(value, traits)) {
      traits = value;
      changed = true;
    }
  }
  if (patch.topics !== undefined) {
    const value = normalizeStringArray(patch.topics, 8, 16, '话题');
    if (!arraysEqual(value, topics)) {
      topics = value;
      changed = true;
    }
  }
  if (patch.status !== undefined) {
    const value = normalizeStatus(patch.status);
    if (value !== status) {
      status = value;
      changed = true;
    }
  }
  if (patch.evidenceCount !== undefined) {
    const value = normalizeEvidenceCount(patch.evidenceCount);
    if (value !== evidenceCount) {
      evidenceCount = value;
      changed = true;
    }
  }
  if (!changed) return null;
  const findings = findLeak(ctx, [alias, summary, style, ...traits, ...topics].join('\n'));
  if (findings.length > 0) {
    // 所有者手填内容同样不能把真实昵称/聊天原文带进提示词与工具返回值。
    throw new MomentsError('CHAT_PRIVACY_LEAK', '人物印象包含聊天隐私信息，已拒绝保存', {
      details: { reasons: findings },
    });
  }
  if (patch.status === undefined) status = 'owner_edited';

  return {
    impressionId: existing.impressionId,
    conversationKey: existing.conversationKey,
    memberRef: existing.memberRef,
    alias,
    displayName: existing.displayName,
    summary,
    traits,
    topics,
    style,
    confidence: existing.confidence,
    evidenceCount,
    status,
    source: 'owner',
    firstSeenAt: existing.firstSeenAt,
    lastSeenAt: existing.lastSeenAt,
    updatedAt: nowIso,
    expiresAt,
  };
}

export function buildAgentUpdate(ctx: ChatMemoryContext,
  existing: MemberImpressionRecord,
  patch: MemberImpressionPatch,
  nowIso: string,
  expiresAt: string,
): MemberImpressionInput | null {
  // Agent 只能追加摘要 / 标签 / 话题 / 风格；alias / status / evidenceCount 一律忽略。
  let summary = existing.summary;
  let traits = [...existing.traits];
  let topics = [...existing.topics];
  let style = existing.style;
  let changed = false;

  if (patch.summary !== undefined) {
    const value = sanitizeAgentText(patch.summary, 300, '印象摘要', false);
    if (value !== summary) {
      summary = value;
      changed = true;
    }
  }
  if (patch.style !== undefined) {
    const value = sanitizeAgentText(patch.style, 120, '说话风格', true);
    if (value !== style) {
      style = value;
      changed = true;
    }
  }
  if (patch.traits !== undefined) {
    const value = sanitizeAgentTraits(patch.traits);
    if (!arraysEqual(value, traits)) {
      traits = value;
      changed = true;
    }
  }
  if (patch.topics !== undefined) {
    const value = sanitizeAgentTopics(patch.topics);
    if (!arraysEqual(value, topics)) {
      topics = value;
      changed = true;
    }
  }
  if (!changed) return null;

  const findings = findLeak(ctx, [summary, style, ...traits, ...topics].join('\n'));
  if (findings.length > 0) {
    throw new MomentsError('CHAT_PRIVACY_LEAK', 'Agent 提交的印象包含聊天隐私信息，已拒绝', {
      details: { reasons: findings },
    });
  }

  return {
    impressionId: existing.impressionId,
    conversationKey: existing.conversationKey,
    memberRef: existing.memberRef,
    alias: existing.alias,
    displayName: existing.displayName,
    summary,
    traits,
    topics,
    style,
    confidence: existing.confidence,
    evidenceCount: existing.evidenceCount,
    status: existing.status,
    source: 'agent',
    firstSeenAt: existing.firstSeenAt,
    lastSeenAt: existing.lastSeenAt,
    updatedAt: nowIso,
    expiresAt,
  };
}

export function assertAliasAvailable(ctx: ChatMemoryContext, existing: MemberImpressionRecord, alias: string): void {
  const others = ctx.store.listMemberImpressions(existing.conversationKey, MAX_MEMBER_SCAN, { includeExpired: true });
  const conflict = others.find((item) => item.memberRef !== existing.memberRef && item.alias === alias);
  if (conflict !== undefined) {
    throw new MomentsError('INVALID_INPUT', '该别名已被同一会话中的其他成员占用');
  }
}
