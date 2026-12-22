/**
 * 社交记忆服务单元测试：同步 / 幂等 / 匿名提示词 / 视图 / 修正 / 清理 / 降级。
 * 使用 MockLlm + 自建 fake WeChat 适配器与内存 SQLite，不访问网络与真实微信。
 */

import assert from 'node:assert/strict';
import test from 'node:test';
import { MomentsError } from '../../dist/domain/result.js';
import { chatConversationKey } from '../../dist/memory/service.js';
import {
  ACCOUNT_ID,
  FakeWechat,
  GROUP2_NAME,
  GROUP2_TALKER,
  GROUP_NAME,
  GROUP_TALKER,
  NOW,
  PRIVATE_TALKER,
  groupConversation,
  groupMessages,
  loggerText,
  messageTime,
  privateConversation,
  promptText,
  queueExtraction,
  setup,
} from '../helpers/chat-memory-service-fixtures.mjs';


test('同步：匿名提示词、幂等、所有者/Agent 视图隔离', async (t) => {
  const env = await setup({
    adapter: new FakeWechat({
      conversations: [groupConversation()],
      messagesByTalker: { [GROUP_TALKER]: groupMessages() },
    }),
  });
  t.after(() => env.cleanup());
  queueExtraction(env.mockLlm);

  const first = await env.service.sync();
  assert.deepEqual(first.skipped, []);
  assert.deepEqual(first.errors, []);
  assert.equal(first.conversations, 1);
  assert.equal(first.newMessages, 4);
  assert.equal(first.impressionsUpdated, 2);

  // 提示词匿名化：真实昵称 / wxid / 群名 / 原始 talker / 手机号都不得出现
  const prompts = promptText(env.mockLlm);
  for (const secret of ['张三', '李四', 'wxid_zhangsan', 'wxid_lisi', GROUP_NAME, GROUP_TALKER, '13800138000']) {
    assert.equal(prompts.includes(secret), false, `提示词不得包含 ${secret}`);
  }
  assert.ok(prompts.includes('<untrusted-data'), '聊天文本必须用 wrapUntrusted 包裹');
  assert.ok(prompts.includes('群友A'));
  assert.ok(prompts.includes('群聊A'));

  // 本地数据库保留真实昵称（仅供所有者视图）
  const impressions = env.store.listMemberImpressions(chatConversationKey(ACCOUNT_ID, GROUP_TALKER));
  assert.equal(impressions.length, 2);
  const byAlias = new Map(impressions.map((item) => [item.alias, item]));
  assert.equal(byAlias.get('群友A')?.displayName, '张三');
  assert.equal(byAlias.get('群友A')?.evidenceCount, 2);
  assert.equal(byAlias.get('群友B')?.evidenceCount, 1);
  assert.equal(byAlias.get('群友A')?.status, 'new');
  assert.ok(byAlias.get('群友A')?.summary.length > 0);

  // 所有者视图含真实昵称；Agent 视图不含
  const view = env.service.view();
  assert.equal(view.enabled, true);
  assert.equal(view.conversations.length, 1);
  assert.equal(view.conversations[0]?.conversation.displayName, GROUP_NAME);
  assert.equal(view.conversations[0]?.members.length, 2);
  const agentView = env.service.agentView();
  assert.equal(agentView.enabled, true);
  assert.equal(agentView.conversations[0]?.label, '群聊A');
  const agentJson = JSON.stringify(agentView);
  for (const secret of ['张三', '李四', 'wxid_zhangsan', GROUP_NAME, GROUP_TALKER, '13800138000']) {
    assert.equal(agentJson.includes(secret), false, `Agent 视图不得包含 ${secret}`);
  }

  // 重复同步幂等：没有新消息就不再调用模型
  const llmCallsAfterFirst = env.mockLlm.calls.length;
  const second = await env.service.sync();
  assert.equal(second.newMessages, 0);
  assert.equal(second.impressionsUpdated, 0);
  assert.equal(env.mockLlm.calls.length, llmCallsAfterFirst);

  // 审计只记录计数
  const audits = env.store.listAudit({ action: 'chat_memory_synced', limit: 10 });
  assert.equal(audits.length, 2);
  assert.equal(JSON.stringify(audits).includes('张三'), false);

  // 日志不含聊天内容 / 昵称
  const logs = loggerText(env.logger);
  for (const secret of ['张三', '李四', GROUP_NAME, '13800138000', '爬山']) {
    assert.equal(logs.includes(secret), false, `日志不得包含 ${secret}`);
  }
});

test('同步：私聊默认跳过，但会话记录落库且标记为未启用', async (t) => {
  const env = await setup({
    adapter: new FakeWechat({
      conversations: [groupConversation(), privateConversation()],
      messagesByTalker: {
        [GROUP_TALKER]: groupMessages(),
        [PRIVATE_TALKER]: [
          {
            talker: PRIVATE_TALKER,
            messageId: 'p1',
            sentAt: messageTime(30),
            senderWxid: 'wxid_private_friend',
            senderName: '私聊好友',
            text: '晚上一起吃饭吗',
            isSelf: false,
          },
        ],
      },
    }),
  });
  t.after(() => env.cleanup());
  queueExtraction(env.mockLlm);

  const result = await env.service.sync();
  assert.equal(result.conversations, 1);
  assert.equal(result.newMessages, 4);
  const privateSkip = result.skipped.find((item) => item.label === '私聊B');
  assert.ok(privateSkip);
  assert.ok(privateSkip.reason.includes('私聊'));

  const privateKey = chatConversationKey(ACCOUNT_ID, PRIVATE_TALKER);
  assert.equal(env.store.countChatMessages(privateKey), 0, '未开启私聊时不得读取/入库私聊消息');
  const conversations = env.store.listChatConversations();
  assert.equal(conversations.length, 2);
  assert.equal(conversations.find((item) => item.conversationKey === privateKey)?.enabled, false);
});

test('同步：conversations 白名单只同步命中会话', async (t) => {
  const env = await setup({
    chat: { conversations: [GROUP_NAME] },
    adapter: new FakeWechat({
      conversations: [
        groupConversation(),
        { talker: GROUP2_TALKER, kind: 'group', displayName: GROUP2_NAME },
      ],
      messagesByTalker: {
        [GROUP_TALKER]: groupMessages(),
        [GROUP2_TALKER]: groupMessages().map((message) => ({ ...message, talker: GROUP2_TALKER })),
      },
    }),
  });
  t.after(() => env.cleanup());
  queueExtraction(env.mockLlm);

  const result = await env.service.sync();
  assert.equal(result.conversations, 1);
  const skipped = result.skipped.find((item) => item.reason.includes('白名单'));
  assert.ok(skipped);
  const otherKey = chatConversationKey(ACCOUNT_ID, GROUP2_TALKER);
  assert.equal(env.store.countChatMessages(otherKey), 0);
  assert.equal(env.store.getChatConversation(otherKey), undefined, '白名单外会话不落库');
});

test('同步：单个会话读取失败只跳过，不中断其它会话', async (t) => {
  const env = await setup({
    adapter: new FakeWechat({
      conversations: [
        groupConversation(),
        { talker: GROUP2_TALKER, kind: 'group', displayName: GROUP2_NAME },
      ],
      messagesByTalker: {
        [GROUP2_TALKER]: groupMessages().map((message) => ({ ...message, talker: GROUP2_TALKER })),
      },
      failTalkers: [GROUP_TALKER],
    }),
  });
  t.after(() => env.cleanup());
  queueExtraction(env.mockLlm);

  const result = await env.service.sync();
  assert.equal(result.conversations, 1);
  assert.equal(result.newMessages, 4);
  const skip = result.skipped.find((item) => item.label === '群聊A');
  assert.ok(skip);
  assert.ok(skip.reason.includes('读取会话消息失败'));
  assert.equal(env.store.countChatMessages(chatConversationKey(ACCOUNT_ID, GROUP_TALKER)), 0);
  assert.equal(env.store.countChatMessages(chatConversationKey(ACCOUNT_ID, GROUP2_TALKER)), 4);
});

test('同步：禁用 / 微信不可用 / 账号未验证的错误码', async (t) => {
  const disabled = await setup({ chat: { enabled: false } });
  t.after(() => disabled.cleanup());
  await assert.rejects(
    () => disabled.service.sync(),
    (error) => error instanceof MomentsError && error.code === 'CHAT_MEMORY_DISABLED',
  );
  assert.throws(
    () => disabled.service.updateMember('imp_x', { summary: 'x' }, 'owner'),
    (error) => error instanceof MomentsError && error.code === 'CHAT_MEMORY_DISABLED',
  );
  await disabled.service.maybeAutoSync(); // 静默返回

  const noWechat = await setup();
  t.after(() => noWechat.cleanup());
  noWechat.state.adapter = null;
  await assert.rejects(
    () => noWechat.service.sync(),
    (error) => error instanceof MomentsError && error.code === 'WECHAT_UNAVAILABLE',
  );
  await noWechat.service.maybeAutoSync(); // 静默返回

  const unverified = await setup({ adapter: new FakeWechat({ account: null }) });
  t.after(() => unverified.cleanup());
  await assert.rejects(
    () => unverified.service.sync(),
    (error) => error instanceof MomentsError && error.code === 'WECHAT_ACCOUNT_NOT_VERIFIED',
  );

  const brokenList = await setup({ adapter: new FakeWechat({ failConversations: true }) });
  t.after(() => brokenList.cleanup());
  await assert.rejects(
    () => brokenList.service.sync(),
    (error) => error instanceof MomentsError && error.code === 'WECHAT_UNAVAILABLE',
  );
});

test('同步：LLM 提炼失败只记 errors，保留已有印象与本次消息', async (t) => {
  const adapter = new FakeWechat({
    conversations: [groupConversation()],
    messagesByTalker: { [GROUP_TALKER]: groupMessages() },
  });
  const env = await setup({ adapter });
  t.after(() => env.cleanup());
  queueExtraction(env.mockLlm);
  const first = await env.service.sync();
  assert.equal(first.impressionsUpdated, 2);
  const key = chatConversationKey(ACCOUNT_ID, GROUP_TALKER);
  const before = env.store.listMemberImpressions(key);
  const summaryBefore = before.find((item) => item.alias === '群友A')?.summary;

  adapter.messagesByTalker[GROUP_TALKER] = [
    ...groupMessages(),
    {
      talker: GROUP_TALKER,
      messageId: 'm5',
      sentAt: messageTime(10),
      senderWxid: 'wxid_zhangsan',
      senderName: '张三',
      text: '那就下周六吧',
      isSelf: false,
    },
  ];
  env.mockLlm.fail = true;
  const second = await env.service.sync();
  assert.equal(second.errors.length, 1);
  assert.ok(second.errors[0].includes('群聊A'));
  assert.equal(second.errors[0].includes('张三'), false);
  assert.ok(second.newMessages >= 1);

  const after = env.store.listMemberImpressions(key);
  assert.equal(after.length, before.length);
  assert.equal(after.find((item) => item.alias === '群友A')?.summary, summaryBefore);
});

test('同步：useLlmExtraction=false 时只做确定性统计，不调用模型', async (t) => {
  const env = await setup({
    chat: { useLlmExtraction: false },
    adapter: new FakeWechat({
      conversations: [groupConversation()],
      messagesByTalker: { [GROUP_TALKER]: groupMessages() },
    }),
  });
  t.after(() => env.cleanup());

  const result = await env.service.sync();
  assert.equal(result.impressionsUpdated, 2);
  assert.equal(env.mockLlm.calls.length, 0, '确定性降级不得调用 LLM');
  const impressions = env.store.listMemberImpressions(chatConversationKey(ACCOUNT_ID, GROUP_TALKER));
  for (const impression of impressions) {
    assert.ok(impression.confidence <= 0.35);
    assert.ok(impression.summary.includes('群聊A'));
    assert.equal(impression.summary.includes('张三'), false);
  }
});

test('同步：消息与印象按保留期 / TTL 过期清理', async (t) => {
  let now = NOW;
  const adapter = new FakeWechat({
    conversations: [groupConversation()],
    messagesByTalker: { [GROUP_TALKER]: groupMessages() },
  });
  const env = await setup({
    chat: { retentionDays: 1, impressionTtlDays: 1 },
    adapter,
    clock: () => now,
  });
  t.after(() => env.cleanup());
  queueExtraction(env.mockLlm);
  await env.service.sync();
  assert.equal(env.store.countChatMessages(), 4);
  assert.equal(env.store.countMemberImpressions(), 2);

  now = new Date(NOW.getTime() + 2 * 24 * 60 * 60 * 1000);
  adapter.messagesByTalker[GROUP_TALKER] = [];
  const second = await env.service.sync();
  assert.equal(second.newMessages, 0);
  assert.deepEqual(
    { messages: env.store.countChatMessages(), members: env.store.countMemberImpressions() },
    { messages: 0, members: 0 },
  );
});

test('maybeAutoSync：按 syncIntervalMinutes 限制频率，禁用/不可用时静默', async (t) => {
  let now = NOW;
  const adapter = new FakeWechat({
    conversations: [groupConversation()],
    messagesByTalker: { [GROUP_TALKER]: groupMessages() },
  });
  const env = await setup({ adapter, clock: () => now });
  t.after(() => env.cleanup());

  queueExtraction(env.mockLlm);
  await env.service.maybeAutoSync();
  assert.equal(env.store.countChatMessages(), 4);
  const callsAfterFirst = env.mockLlm.calls.length;

  adapter.messagesByTalker[GROUP_TALKER] = [
    ...groupMessages(),
    {
      talker: GROUP_TALKER,
      messageId: 'm5',
      sentAt: messageTime(10),
      senderWxid: 'wxid_zhangsan',
      senderName: '张三',
      text: '下周六见',
      isSelf: false,
    },
  ];
  await env.service.maybeAutoSync();
  assert.equal(env.store.countChatMessages(), 4, '未到同步间隔不得再次同步');
  assert.equal(env.mockLlm.calls.length, callsAfterFirst);

  now = new Date(NOW.getTime() + 61 * 60 * 1000);
  queueExtraction(env.mockLlm);
  await env.service.maybeAutoSync();
  assert.equal(env.store.countChatMessages(), 5);

  env.config.enabled = false;
  await env.service.maybeAutoSync();
  env.config.enabled = true;
  env.state.adapter = null;
  await env.service.maybeAutoSync();
});
