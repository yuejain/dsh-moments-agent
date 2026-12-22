import type { ChatMemoryConfig } from '../../config.js';
import { newId } from '../../domain/ids.js';
import type { ChatConversationRecord, MemberImpressionRecord } from '../../domain/types.js';
import type { MemberImpressionInput } from '../../storage/store.js';
import { allocateMemberAlias } from '../alias.js';
import { findChatLeak, type ChatLeakContext } from '../guard.js';
import { buildHeuristicImpressions } from '../heuristics.js';
import type {
  ChatExtractionMessage,
  ExistingImpressionBrief,
  ExtractedMemberImpression,
} from '../impression-builder.js';
import { mergeImpression } from '../merge.js';
import type { ChatMemoryContext } from './context.js';
import { MAX_MEMBER_SCAN } from './limits.js';
import { errorCodeOf } from './normalization.js';
import { isBriefSafe } from './privacy.js';

export async function updateConversationImpressions(ctx: ChatMemoryContext,
  conversation: ChatConversationRecord,
  evidence: ReadonlyMap<string, number>,
  now: Date,
  errors: string[],
  config: ChatMemoryConfig,
): Promise<number> {
  const recent = [
    ...ctx.store.listChatMessages(conversation.conversationKey, config.maxMessagesPerConversation),
  ].reverse();
  if (recent.length === 0) return 0;

  const memberOrder: string[] = [];
  const memberInfo = new Map<string, { senderName: string; texts: string[]; lastSentAt: string | null; }>();
  for (const message of recent) {
    if (message.isSelf) continue;
    const info = memberInfo.get(message.memberRef);
    if (info === undefined) {
      if (memberInfo.size >= config.maxMembersPerConversation) continue;
      memberInfo.set(message.memberRef, {
        senderName: message.senderName,
        texts: [message.text],
        lastSentAt: message.sentAt,
      });
      memberOrder.push(message.memberRef);
    } else {
      info.texts.push(message.text);
      if (info.senderName === '' && message.senderName !== '') info.senderName = message.senderName;
      if (info.lastSentAt === null || message.sentAt > info.lastSentAt) info.lastSentAt = message.sentAt;
    }
  }
  const targets = memberOrder.filter((memberRef) => (evidence.get(memberRef) ?? 0) > 0);
  if (targets.length === 0) return 0;

  const existingList = ctx.store.listMemberImpressions(conversation.conversationKey, MAX_MEMBER_SCAN, {
    includeExpired: true,
  });
  const existingByRef = new Map(existingList.map((item) => [item.memberRef, item]));

  // 稳定别名：已有印象保留原别名，新成员按最大序号 +1 分配。
  const usedAliases = existingList.map((item) => item.alias);
  const aliasByRef = new Map<string, string>();
  for (const memberRef of memberOrder) {
    const existingAlias = existingByRef.get(memberRef)?.alias;
    if (existingAlias !== undefined) {
      aliasByRef.set(memberRef, existingAlias);
      continue;
    }
    const alias = allocateMemberAlias(conversation.kind, usedAliases);
    usedAliases.push(alias);
    aliasByRef.set(memberRef, alias);
  }

  const extractionMessages: ChatExtractionMessage[] = [];
  for (const message of recent) {
    if (message.isSelf) {
      extractionMessages.push({
        memberRef: message.memberRef,
        alias: '',
        text: message.text,
        sentAt: message.sentAt,
        isSelf: true,
      });
      continue;
    }
    const alias = aliasByRef.get(message.memberRef);
    if (alias === undefined) continue;
    extractionMessages.push({
      memberRef: message.memberRef,
      alias,
      text: message.text,
      sentAt: message.sentAt,
      isSelf: false,
    });
  }

  // 提炼提示词只使用通过泄漏检查的既有摘要/标签：owner 手填或历史数据里的真实身份不喂给模型。
  const localContext: ChatLeakContext = {
    realNames: [
      conversation.displayName,
      ...[...memberInfo.values()].map((info) => info.senderName),
      ...existingList.map((item) => item.displayName),
    ].filter((name) => name.trim().length >= 2),
    messageTexts: recent.map((message) => message.text),
  };
  const existingBriefs: ExistingImpressionBrief[] = targets
    .map((memberRef) => existingByRef.get(memberRef))
    .filter((item): item is MemberImpressionRecord => item !== undefined)
    .slice(0, 12)
    .map((item) => ({
      alias: isBriefSafe(item.alias, localContext) ? item.alias : `成员${item.impressionId.slice(-4)}`,
      summary: isBriefSafe(item.summary, localContext) ? item.summary : '',
      traits: item.traits.filter((trait) => isBriefSafe(trait, localContext)),
    }))
    .filter((item) => item.summary !== '' || item.traits.length > 0);

  const heuristicMembers = targets
    .map((memberRef) => ({
      memberRef,
      alias: aliasByRef.get(memberRef) ?? '',
      texts: memberInfo.get(memberRef)?.texts ?? [],
    }))
    .filter((member) => member.alias !== '');
  const heuristicByRef = new Map(
    buildHeuristicImpressions({
      conversationLabel: conversation.label,
      kind: conversation.kind,
      members: heuristicMembers,
    }).map((item) => [item.memberRef, item]),
  );

  let llmResults: ExtractedMemberImpression[] = [];
  if (config.useLlmExtraction) {
    try {
      llmResults = await ctx.builder.build({
        conversationLabel: conversation.label,
        kind: conversation.kind,
        messages: extractionMessages,
        existing: existingBriefs,
      });
    } catch (error) {
      errors.push(`人物印象提炼失败（${conversation.label}）`);
      ctx.logger.warn('社交记忆人物印象提炼失败，保留既有印象', {
        label: conversation.label,
        errorCode: errorCodeOf(error),
      });
      return 0;
    }
  }
  const llmByRef = new Map<string, ExtractedMemberImpression>();
  for (const item of llmResults) {
    if (!llmByRef.has(item.memberRef)) llmByRef.set(item.memberRef, item);
  }

  let updated = 0;
  for (const memberRef of targets) {
    const info = memberInfo.get(memberRef);
    const alias = aliasByRef.get(memberRef);
    if (info === undefined || alias === undefined) continue;
    const existing = existingByRef.get(memberRef);
    const fallback = heuristicByRef.get(memberRef);
    let candidate = llmByRef.get(memberRef) ?? fallback;
    if (candidate === undefined) continue;
    const candidateText = `${candidate.summary}\n${candidate.style}\n${candidate.topics.join('\n')}`;
    if (findChatLeak(candidateText, localContext).length > 0) {
      if (fallback === undefined) continue;
      ctx.logger.debug('人物印象疑似包含隐私内容，回退为确定性统计', { label: conversation.label });
      candidate = fallback;
    }

    const merged = mergeImpression({
      existing,
      extracted: candidate,
      alias,
      displayName: info.senderName,
      evidenceIncrement: evidence.get(memberRef) ?? 0,
      lastSeenAt: info.lastSentAt,
      now,
      impressionTtlDays: config.impressionTtlDays,
    });
    const record: MemberImpressionInput = {
      ...merged,
      impressionId: existing?.impressionId ?? newId('imp'),
      conversationKey: conversation.conversationKey,
      memberRef,
    };
    ctx.store.upsertMemberImpression(record);
    updated += 1;
  }
  return updated;
}
