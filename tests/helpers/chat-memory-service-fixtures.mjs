import assert from 'node:assert/strict';
import { MomentsError } from '../../dist/domain/result.js';
import { ChatMemoryService } from '../../dist/memory/service.js';
import { createTestContext, MockLlm } from './mock.mjs';

export const ACCOUNT_ID = 'wxid_owner_account';

export const GROUP_TALKER = '12345678@chatroom';

export const GROUP_NAME = '周末爬山群';

export const PRIVATE_TALKER = 'wxid_private_friend';

export const PRIVATE_NAME = '私聊好友';

export const GROUP2_TALKER = '87654321@chatroom';

export const GROUP2_NAME = '工作交流群';

// 使用「当前时间」作为基准，保证服务注入时钟与 store 内部时钟一致；
// 消息时间相对基准偏移，便于测试近 7 天窗口与过期清理。
export const NOW = new Date();

export const BASE_TIME = NOW.getTime() - 3 * 60 * 60 * 1000;

export function messageTime(offsetMinutes) {
  return new Date(BASE_TIME + offsetMinutes * 60 * 1000).toISOString();
}


export function chatConfig(overrides = {}) {
  return {
    enabled: true,
    includePrivate: false,
    conversations: [],
    syncIntervalMinutes: 60,
    maxMessagesPerConversation: 100,
    retentionDays: 30,
    impressionTtlDays: 90,
    maxMembersPerConversation: 50,
    anonymizeInPrompts: true,
    useLlmExtraction: true,
    ...overrides,
  };
}

export function makeLogger() {
  const records = [];
  const push = (level) => (message, meta) => records.push({ level, message, meta });
  return {
    records,
    impl: {
      debug: push('debug'),
      info: push('info'),
      warn: push('warn'),
      error: push('error'),
    },
  };
}

export class FakeWechat {
  constructor(options = {}) {
    this.account = options.account === undefined
      ? { accountId: options.accountId ?? ACCOUNT_ID, ownWxid: 'wxid_self' }
      : options.account;
    this.conversations = options.conversations ?? [];
    this.messagesByTalker = options.messagesByTalker ?? {};
    this.failConversations = options.failConversations ?? false;
    this.failTalkers = options.failTalkers ?? [];
    this.calls = [];
  }

  async checkHealth() {
    return { status: 'ok', message: 'fake' };
  }

  async getAccount() {
    return this.account;
  }

  async sendText() {
    return { delivered: true };
  }

  async listOwnerMessages() {
    return [];
  }

  async fetchImage() {
    throw new Error('fake 适配器不支持图片');
  }

  async listConversations(limit) {
    this.calls.push({ method: 'listConversations', limit });
    if (this.failConversations) throw new Error('mock listConversations failure');
    return this.conversations.slice(0, limit);
  }

  async listConversationMessages(talker, limit) {
    this.calls.push({ method: 'listConversationMessages', talker, limit });
    if (this.failTalkers.includes(talker)) throw new Error('mock messages failure');
    return (this.messagesByTalker[talker] ?? []).slice(0, limit);
  }
}

export function groupConversation() {
  return { talker: GROUP_TALKER, kind: 'group', displayName: GROUP_NAME };
}

export function privateConversation() {
  return { talker: PRIVATE_TALKER, kind: 'private', displayName: PRIVATE_NAME };
}

export function groupMessages() {
  return [
    {
      talker: GROUP_TALKER,
      messageId: 'm1',
      sentAt: messageTime(0),
      senderWxid: 'wxid_zhangsan',
      senderName: '张三',
      text: '周末去爬山吗？我新买了登山杖',
      isSelf: false,
    },
    {
      talker: GROUP_TALKER,
      messageId: 'm2',
      sentAt: messageTime(1),
      senderWxid: 'wxid_lisi',
      senderName: '李四',
      text: '哈哈哈 我上周刚去过 累死了',
      isSelf: false,
    },
    {
      talker: GROUP_TALKER,
      messageId: 'm3',
      sentAt: messageTime(2),
      senderWxid: 'wxid_self',
      senderName: '本人',
      text: '我这周有事，下周吧',
      isSelf: true,
    },
    {
      talker: GROUP_TALKER,
      messageId: 'm4',
      sentAt: messageTime(3),
      senderWxid: 'wxid_zhangsan',
      senderName: '张三',
      text: '手机号 13800138000，回头联系',
      isSelf: false,
    },
  ];
}

export function extractionMembers(overrides = {}) {
  return [
    {
      alias: '群友A',
      summary: '在群里比较活跃，常用短句接话并主动约活动。',
      traits: ['爱玩梗', '表达简短'],
      topics: ['爬山', '装备'],
      style: '短句、轻松',
      confidence: 0.7,
      ...(overrides.A ?? {}),
    },
    {
      alias: '群友B',
      summary: '喜欢分享自己的经历和感受。',
      traits: ['乐于分享', '语气温和'],
      topics: ['旅行'],
      style: '口语化',
      confidence: 0.5,
      ...(overrides.B ?? {}),
    },
  ];
}

export function queueExtraction(mockLlm, members = extractionMembers()) {
  mockLlm.queues.other.push(JSON.stringify({ members }));
}

export async function setup(options = {}) {
  const mockLlm = options.llm ?? new MockLlm();
  const ctx = await createTestContext({ llm: mockLlm });
  const config = chatConfig(options.chat ?? {});
  const logger = makeLogger();
  const state = { adapter: options.adapter ?? new FakeWechat() };
  const service = new ChatMemoryService({
    store: ctx.store,
    config: () => config,
    wechat: () => state.adapter,
    llm: mockLlm,
    logger: logger.impl,
    clock: options.clock ?? (() => NOW),
  });
  return {
    store: ctx.store,
    config,
    logger,
    service,
    state,
    mockLlm,
    cleanup: () => ctx.cleanup(),
  };
}

export function promptText(mockLlm) {
  return mockLlm.calls
    .map((call) => `${call.system ?? ''}\n${(call.messages ?? []).map((message) => message.content).join('\n')}`)
    .join('\n');
}

export function loggerText(logger) {
  return JSON.stringify(logger.records);
}

export function captureError(fn, expectedCode) {
  try {
    fn();
  } catch (error) {
    assert.ok(error instanceof MomentsError, '应抛出 MomentsError');
    if (expectedCode !== undefined) assert.equal(error.code, expectedCode);
    return error;
  }
  assert.fail(`预期抛出 ${expectedCode ?? '错误'}，但没有抛出`);
}
