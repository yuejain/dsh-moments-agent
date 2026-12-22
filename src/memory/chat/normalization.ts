import { MomentsError } from '../../domain/result.js';
import type { MemberImpressionStatus } from '../../domain/types.js';
import type { ChatMessageInput } from '../../storage/store.js';
import { isControlledTrait } from '../impression-builder.js';
import { ALIAS_PATTERN, MAX_ALIAS_LENGTH, MAX_SIGNAL_LENGTH, URL_PATTERN } from './limits.js';


export function matchesWhitelist(whitelist: readonly string[], displayName: string, conversationKey: string): boolean {
  if (whitelist.length === 0) return true;
  const name = displayName.trim();
  return whitelist.some((item) => {
    const value = item.trim();
    return value !== '' && (value === conversationKey || value === name);
  });
}

export function countEvidence(messages: readonly ChatMessageInput[]): Map<string, number> {
  const counts = new Map<string, number>();
  for (const message of messages) {
    if (message.isSelf || message.memberRef === '') continue;
    counts.set(message.memberRef, (counts.get(message.memberRef) ?? 0) + 1);
  }
  return counts;
}

export function describeAtmosphere(messages: readonly { text: string; isSelf: boolean; }[]): string {
  const texts = messages.filter((message) => !message.isSelf).map((message) => message.text);
  if (texts.length === 0) return '以本人发言为主';
  const questions = texts.filter((text) => /[?？]|吗|怎么|为什么|如何/.test(text)).length;
  const playful = texts.filter((text) => /哈|233|笑死|😂|🤣/.test(text)).length;
  if (questions * 2 >= texts.length) return '提问与讨论较多';
  if (playful * 2 >= texts.length) return '气氛轻松、玩梗较多';
  return '以日常闲聊为主';
}

export function clampSignal(signal: string): string {
  const compact = signal.replace(/\s+/g, ' ').trim();
  if (compact.length <= MAX_SIGNAL_LENGTH) return compact;
  return `${compact.slice(0, MAX_SIGNAL_LENGTH - 1)}…`;
}

export function normalizeIso(value: unknown): string | null {
  if (typeof value !== 'string' || value.trim() === '') return null;
  const date = new Date(value);
  if (Number.isNaN(date.getTime())) return null;
  return date.toISOString();
}

export function addName(names: Set<string>, value: string): void {
  const name = value.trim();
  if (name !== '') names.add(name);
}

export function errorCodeOf(error: unknown): string {
  if (error instanceof MomentsError) return error.code;
  if (error instanceof Error) return error.name;
  return 'unknown';
}

export function normalizeAliasInput(value: unknown): string {
  if (typeof value !== 'string') throw new MomentsError('INVALID_INPUT', '别名必须是字符串');
  const alias = value.trim();
  if (!ALIAS_PATTERN.test(alias) || alias.length > MAX_ALIAS_LENGTH) {
    throw new MomentsError('INVALID_INPUT', '别名只能是 1~8 个中文/字母/数字/下划线');
  }
  return alias;
}

export function normalizeTextInput(value: unknown, maxLength: number, label: string, allowEmpty: boolean): string {
  if (typeof value !== 'string') throw new MomentsError('INVALID_INPUT', `${label}必须是字符串`);
  const text = value.trim();
  if (!allowEmpty && text === '') throw new MomentsError('INVALID_INPUT', `${label}不能为空`);
  if (text.length > maxLength) throw new MomentsError('INVALID_INPUT', `${label}最多 ${maxLength} 字`);
  return text;
}

export function normalizeStringArray(
  value: unknown,
  maxItems: number,
  maxItemLength: number,
  label: string,
): string[] {
  if (!Array.isArray(value)) throw new MomentsError('INVALID_INPUT', `${label}必须是字符串数组`);
  if (value.length > maxItems) throw new MomentsError('INVALID_INPUT', `${label}最多 ${maxItems} 个`);
  const items: string[] = [];
  for (const item of value) {
    if (typeof item !== 'string') throw new MomentsError('INVALID_INPUT', `${label}必须是字符串数组`);
    const text = item.trim();
    if (text === '' || text.length > maxItemLength) {
      throw new MomentsError('INVALID_INPUT', `${label}每项需为 1~${maxItemLength} 字`);
    }
    if (!items.includes(text)) items.push(text);
  }
  return items;
}

export function normalizeStatus(value: unknown): MemberImpressionStatus {
  if (value === 'new' || value === 'observed' || value === 'owner_edited') return value;
  throw new MomentsError('INVALID_INPUT', '人物印象状态无效');
}

export function normalizeEvidenceCount(value: unknown): number {
  if (typeof value !== 'number' || !Number.isInteger(value) || value < 0 || value > 100_000) {
    throw new MomentsError('INVALID_INPUT', '证据条数必须是非负整数');
  }
  return value;
}

export function sanitizeAgentText(value: unknown, maxLength: number, label: string, allowEmpty: boolean): string {
  if (typeof value !== 'string') throw new MomentsError('INVALID_INPUT', `${label}必须是字符串`);
  const compact = value
    .replace(URL_PATTERN, ' ')
    .replace(/[\r\n]+/g, ' ')
    .replace(/\s{2,}/g, ' ')
    .trim();
  if (!allowEmpty && compact === '') throw new MomentsError('INVALID_INPUT', `${label}不能为空`);
  if (compact.length > maxLength) throw new MomentsError('INVALID_INPUT', `${label}最多 ${maxLength} 字`);
  return compact;
}

export function sanitizeAgentTraits(value: unknown): string[] {
  if (!Array.isArray(value)) throw new MomentsError('INVALID_INPUT', '标签必须是字符串数组');
  const traits: string[] = [];
  for (const item of value) {
    if (typeof item !== 'string') continue;
    const trait = item.trim();
    if (!isControlledTrait(trait)) continue;
    if (!traits.includes(trait)) traits.push(trait);
    if (traits.length >= 6) break;
  }
  if (traits.length === 0 && value.length > 0) {
    throw new MomentsError('INVALID_INPUT', 'Agent 标签必须来自受控标签列表');
  }
  return traits;
}

export function sanitizeAgentTopics(value: unknown): string[] {
  if (!Array.isArray(value)) throw new MomentsError('INVALID_INPUT', '话题必须是字符串数组');
  const topics: string[] = [];
  for (const item of value) {
    if (typeof item !== 'string') continue;
    const topic = item
      .replace(URL_PATTERN, ' ')
      .replace(/[\r\n]+/g, ' ')
      .replace(/\s{2,}/g, ' ')
      .trim()
      .slice(0, 16);
    if (topic === '' || topics.includes(topic)) continue;
    if (findChatLeakSignature(topic)) continue;
    topics.push(topic);
    if (topics.length >= 8) break;
  }
  return topics;
}

/** 轻量注入特征检查：不做完整门禁（话题类字段），只排除明显的注入样式。 */
export function findChatLeakSignature(text: string): boolean {
  return /<\/?(?:system|assistant|tool|untrusted-data)[^>]*>|忽略(?:之前|以上|所有)/i.test(text);
}

export function arraysEqual(left: readonly string[], right: readonly string[]): boolean {
  if (left.length !== right.length) return false;
  return left.every((item, index) => item === right[index]);
}
