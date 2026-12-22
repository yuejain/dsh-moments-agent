import { findChatLeak, type ChatLeakContext } from '../guard.js';
import type { ChatMemoryContext } from './context.js';
import { GUARD_MESSAGE_LIMIT } from './contracts.js';
import { MAX_MEMBER_SCAN } from './limits.js';
import { addName, errorCodeOf } from './normalization.js';

export function findLeak(ctx: ChatMemoryContext, text: string): string[] {
  return findChatLeak(text, leakContext(ctx));
}

export function cleanupExpired(ctx: ChatMemoryContext, nowIso: string): number {
  let removed = 0;
  try {
    removed += ctx.store.pruneChatMessages(nowIso);
  } catch (error) {
    ctx.logger.warn('清理过期聊天消息失败', { errorCode: errorCodeOf(error) });
  }
  try {
    const expired = ctx.store
      .listMemberImpressions(undefined, MAX_MEMBER_SCAN, { includeExpired: true })
      .filter((item) => item.expiresAt < nowIso);
    for (const item of expired) {
      try {
        ctx.store.deleteMemberImpression(item.impressionId);
        removed += 1;
      } catch {
        // 单条清理失败不打断同步
      }
    }
  } catch (error) {
    ctx.logger.warn('清理过期人物印象失败', { errorCode: errorCodeOf(error) });
  }
  return removed;
}

/**
   * 泄漏门禁的本地上下文。
   *
   * 文本池用「跨会话最近 GUARD_MESSAGE_LIMIT 条」而不是按会话各取一段，避免老会话的
   * 独特原话因截断而漏检。读取失败时返回 degraded=true，让门禁 fail-closed。
   */
export function leakContext(ctx: ChatMemoryContext): ChatLeakContext {
  const names = new Set<string>();
  const texts: string[] = [];
  let degraded = false;
  try {
    for (const conversation of ctx.store.listChatConversations()) {
      addName(names, conversation.displayName);
      if (conversation.talker.length >= 10) addName(names, conversation.talker);
    }
    for (const message of ctx.store.listRecentChatMessages(GUARD_MESSAGE_LIMIT)) {
      addName(names, message.senderName);
      if (message.text !== '') texts.push(message.text);
    }
    for (const impression of ctx.store.listMemberImpressions(undefined, MAX_MEMBER_SCAN, { includeExpired: true })) {
      addName(names, impression.displayName);
    }
  } catch (error) {
    degraded = true;
    ctx.logger.warn('读取社交记忆泄漏门禁数据失败，门禁将 fail-closed', { errorCode: errorCodeOf(error) });
  }
  return {
    realNames: [...names].filter((name) => name.trim().length >= 2),
    messageTexts: texts.slice(0, GUARD_MESSAGE_LIMIT),
    ...(degraded ? { degraded: true } : {}),
  };
}

/** 字段是否可安全喂给模型：空字符串视为安全，非空且命中泄漏则不安全。 */
export function isBriefSafe(value: string, context: ChatLeakContext): boolean {
  return value === '' || findChatLeak(value, context).length === 0;
}

/**
   * Agent 可见摘要的字段级过滤：历史数据或所有者手填内容若含真实昵称/原文片段，
   * 从 Agent 视图（工具返回值）里剔除，避免模型看到身份信息。
   * 真实昵称/原文仍保留在本地所有者视图，供管理页辨认与修正。
   */
export function sanitizeAgentBrief(ctx: ChatMemoryContext,
  fields: {
    alias: string;
    summary: string;
    traits: readonly string[];
    topics: readonly string[];
    style: string;
  },
  context: ChatLeakContext,
  impressionId: string,
): { alias: string; summary: string; traits: string[]; topics: string[]; style: string; } {
  return {
    alias: isBriefSafe(fields.alias, context) ? fields.alias : `成员${impressionId.slice(-4)}`,
    summary: isBriefSafe(fields.summary, context) ? fields.summary : '',
    style: isBriefSafe(fields.style, context) ? fields.style : '',
    traits: fields.traits.filter((item) => item !== '' && isBriefSafe(item, context)),
    topics: fields.topics.filter((item) => item !== '' && isBriefSafe(item, context)),
  };
}
