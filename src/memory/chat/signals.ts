import { findChatLeak } from '../guard.js';
import type { ChatMemoryContext } from './context.js';
import { MAX_COMPOSE_BRIEF_LENGTH, MAX_SIGNALS, RECENT_SIGNAL_DAYS } from './limits.js';
import { clampSignal, describeAtmosphere } from './normalization.js';
import { leakContext } from './privacy.js';


/** 匿名聊天信号（≤4 条）：只用会话标签 + 活跃度/氛围 + 话题/标签。 */
export function ideaSignals(ctx: ChatMemoryContext, now: Date = ctx.clock()): string[] {
  const config = ctx.config();
  if (!config.enabled) return [];
  const nowIso = now.toISOString();
  const sinceIso = new Date(now.getTime() - RECENT_SIGNAL_DAYS * 24 * 60 * 60 * 1000).toISOString();
  const context = leakContext(ctx);
  const conversations = ctx.store.listChatConversations({ enabledOnly: true });
  const labelByKey = new Map(conversations.map((conversation) => [conversation.conversationKey, conversation.label]));
  const signals: string[] = [];

  for (const conversation of conversations) {
    const messages = ctx.store
      .listChatMessages(conversation.conversationKey, config.maxMessagesPerConversation)
      .filter((message) => message.sentAt >= sinceIso && message.sentAt <= nowIso);
    if (messages.length === 0) continue;
    const activeMembers = new Set(messages.filter((message) => !message.isSelf).map((message) => message.memberRef)).size;
    const selfCount = messages.filter((message) => message.isSelf).length;
    const parts = [`${conversation.label} 近 ${RECENT_SIGNAL_DAYS} 天有 ${messages.length} 条交流`];
    if (activeMembers > 0) parts.push(`${activeMembers} 位成员参与`);
    if (selfCount > 0) parts.push(`其中本人 ${selfCount} 条`);
    parts.push(describeAtmosphere(messages));
    signals.push(clampSignal(parts.join('，')));
  }

  for (const impression of ctx.store.listTopMemberImpressions(nowIso, 8)) {
    const label = labelByKey.get(impression.conversationKey);
    if (label === undefined) continue;
    const focus = impression.topics.length > 0 ? impression.topics.slice(0, 2) : impression.traits.slice(0, 2);
    if (focus.length === 0) continue;
    signals.push(clampSignal(`${label} 的 ${impression.alias} 近期更关注：${focus.join('、')}`));
  }

  return signals.filter((signal) => findChatLeak(signal, context).length === 0).slice(0, MAX_SIGNALS);
}

/** 匿名社交氛围 + 人物印象（≤2000 字），供文案创作弱参考。 */
export function composeBrief(ctx: ChatMemoryContext, now: Date = ctx.clock()): string {
  const config = ctx.config();
  if (!config.enabled) return '';
  const nowIso = now.toISOString();
  const context = leakContext(ctx);
  const conversations = ctx.store.listChatConversations({ enabledOnly: true });
  const labelByKey = new Map(conversations.map((conversation) => [conversation.conversationKey, conversation.label]));
  const signals = ctx.api.ideaSignals(now);
  const impressions = ctx.store
    .listTopMemberImpressions(nowIso, 12)
    .filter((impression) => labelByKey.has(impression.conversationKey));

  const lines: string[] = [];
  let hasContent = false;
  if (signals.length > 0) {
    lines.push(`## 匿名社交氛围（${conversations.length} 个会话，仅作弱参考）`);
    for (const signal of signals) lines.push(`- ${signal}`);
    hasContent = true;
  }
  if (impressions.length > 0) {
    const memberLines: string[] = [];
    for (const impression of impressions) {
      const label = labelByKey.get(impression.conversationKey) ?? '';
      const parts: string[] = [];
      if (impression.summary !== '') parts.push(impression.summary);
      if (impression.traits.length > 0) parts.push(`标签：${impression.traits.join('、')}`);
      if (impression.topics.length > 0) parts.push(`话题：${impression.topics.slice(0, 4).join('、')}`);
      if (impression.style !== '') parts.push(`风格：${impression.style}`);
      if (parts.length === 0) continue;
      const line = `- ${label} / ${impression.alias}：${parts.join('；')}`;
      if (findChatLeak(line, context).length > 0) continue;
      memberLines.push(line);
    }
    if (memberLines.length > 0) {
      if (hasContent) lines.push('');
      lines.push('## 匿名人物印象（互动倾向，仅作弱参考）');
      lines.push(...memberLines);
      hasContent = true;
    }
  }
  if (!hasContent) return '';

  lines.push(
    '',
    '使用规则：以上只是匿名氛围与互动倾向，只能作为弱参考；不得引用聊天原文、真实昵称或具体人物身份，也不得据此编造亲身经历。',
  );
  const brief = lines.join('\n');
  if (brief.length <= MAX_COMPOSE_BRIEF_LENGTH) return brief;
  return `${brief.slice(0, MAX_COMPOSE_BRIEF_LENGTH - 1)}…`;
}
