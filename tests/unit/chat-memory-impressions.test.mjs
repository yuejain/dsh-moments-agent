import assert from 'node:assert/strict';
import test from 'node:test';
import { MomentsError } from '../../dist/domain/result.js';
import { chatConversationKey } from '../../dist/memory/service.js';
import {
  ACCOUNT_ID,
  captureError,
  extractionMembers,
  FakeWechat,
  GROUP_NAME,
  GROUP_TALKER,
  groupConversation,
  groupMessages,
  messageTime,
  queueExtraction,
  setup,
} from '../helpers/chat-memory-service-fixtures.mjs';


test('泄漏门禁：草稿含真实昵称或 8 字原文片段被拒绝', async (t) => {
  const env = await setup({
    adapter: new FakeWechat({
      conversations: [groupConversation()],
      messagesByTalker: { [GROUP_TALKER]: groupMessages() },
    }),
  });
  t.after(() => env.cleanup());
  queueExtraction(env.mockLlm);
  await env.service.sync();

  for (const draft of ['今天和群里的张三聊了聊', `${GROUP_NAME}又热闹起来了`]) {
    const error = captureError(() => env.service.assertNoLeak(draft, '草稿'), 'CHAT_PRIVACY_LEAK');
    assert.equal(error.message.includes('张三'), false);
  }
  const fragmentError = captureError(
    () => env.service.assertNoLeak('他说我上周刚去过累死', '草稿'),
    'CHAT_PRIVACY_LEAK',
  );
  assert.ok(fragmentError.details.reasons.length > 0);

  assert.doesNotThrow(() => env.service.assertNoLeak('端侧推理成本正在变化', '草稿'));
});

test('弱参考：ideaSignals ≤4 匿名、composeBrief ≤2000 匿名、禁用时为空', async (t) => {
  const env = await setup({
    adapter: new FakeWechat({
      conversations: [groupConversation()],
      messagesByTalker: { [GROUP_TALKER]: groupMessages() },
    }),
  });
  t.after(() => env.cleanup());
  queueExtraction(env.mockLlm);
  await env.service.sync();

  const signals = env.service.ideaSignals();
  assert.ok(signals.length >= 1 && signals.length <= 4);
  assert.ok(signals.some((signal) => signal.includes('群聊A')));
  for (const signal of signals) {
    assert.ok(signal.length <= 200);
    for (const secret of ['张三', '李四', GROUP_NAME, GROUP_TALKER]) {
      assert.equal(signal.includes(secret), false, `信号不得包含 ${secret}`);
    }
  }

  const brief = env.service.composeBrief();
  assert.ok(brief.length > 0);
  assert.ok(brief.length <= 2000);
  assert.ok(brief.includes('群聊A'));
  for (const secret of ['张三', '李四', GROUP_NAME, GROUP_TALKER, '13800138000']) {
    assert.equal(brief.includes(secret), false, `composeBrief 不得包含 ${secret}`);
  }

  env.config.enabled = false;
  assert.deepEqual(env.service.ideaSignals(), []);
  assert.equal(env.service.composeBrief(), '');
  const disabledView = env.service.agentView();
  assert.equal(disabledView.enabled, false);
  assert.deepEqual(disabledView.conversations, []);
  assert.deepEqual(disabledView.signals, []);
});


test('updateMember：owner 修正受保护，agent 只能改摘要/标签/话题/风格', async (t) => {
  const env = await setup({
    adapter: new FakeWechat({
      conversations: [groupConversation()],
      messagesByTalker: { [GROUP_TALKER]: groupMessages() },
    }),
  });
  t.after(() => env.cleanup());
  queueExtraction(env.mockLlm);
  await env.service.sync();
  const key = chatConversationKey(ACCOUNT_ID, GROUP_TALKER);
  const [first] = env.store.listMemberImpressions(key);
  assert.ok(first);
  const impressionId = first.impressionId;

  const ownerUpdated = env.service.updateMember(impressionId, { summary: '所有者写的摘要' }, 'owner');
  assert.equal(ownerUpdated.summary, '所有者写的摘要');
  assert.equal(ownerUpdated.status, 'owner_edited');
  assert.equal(ownerUpdated.source, 'owner');

  const aliasUpdated = env.service.updateMember(impressionId, { alias: '老张' }, 'owner');
  assert.equal(aliasUpdated.alias, '老张');
  assert.equal(env.service.agentView().conversations[0]?.members.some((item) => item.alias === '老张'), true);

  // Agent 更新：alias / status / evidenceCount 被忽略
  const agentUpdated = env.service.updateMember(
    impressionId,
    {
      alias: '不该生效',
      status: 'new',
      evidenceCount: 999,
      summary: 'Agent 补充的观察',
      traits: ['认真讨论'],
      style: '更克制',
    },
    'agent',
  );
  assert.equal(agentUpdated.alias, '老张');
  assert.equal(agentUpdated.status, 'owner_edited');
  assert.equal(agentUpdated.evidenceCount, aliasUpdated.evidenceCount);
  assert.equal(agentUpdated.summary, 'Agent 补充的观察');
  assert.equal(agentUpdated.source, 'agent');

  assert.throws(
    () => env.service.updateMember(impressionId, { traits: ['随便编的标签'] }, 'agent'),
    (error) => error instanceof MomentsError && error.code === 'INVALID_INPUT',
  );
  assert.throws(
    () => env.service.updateMember(impressionId, { summary: '张三今天又在群里约爬山' }, 'agent'),
    (error) => error instanceof MomentsError && error.code === 'CHAT_PRIVACY_LEAK',
  );

  // 所有者把别名改成别的成员已用的别名 → 冲突
  const [, second] = env.store.listMemberImpressions(key);
  assert.ok(second);
  assert.throws(
    () => env.service.updateMember(second.impressionId, { alias: '老张' }, 'owner'),
    (error) => error instanceof MomentsError && error.code === 'INVALID_INPUT',
  );
  assert.throws(
    () => env.service.updateMember('imp_missing', { summary: 'x' }, 'owner'),
    (error) => error instanceof MomentsError && error.code === 'NOT_FOUND',
  );
});

test('owner_edited 印象不被后续自动同步覆盖，证据仍可累计', async (t) => {
  const adapter = new FakeWechat({
    conversations: [groupConversation()],
    messagesByTalker: { [GROUP_TALKER]: groupMessages() },
  });
  const env = await setup({ adapter });
  t.after(() => env.cleanup());
  queueExtraction(env.mockLlm);
  await env.service.sync();
  const key = chatConversationKey(ACCOUNT_ID, GROUP_TALKER);
  const target = env.store.listMemberImpressions(key).find((item) => item.alias === '群友A');
  assert.ok(target);
  env.service.updateMember(target.impressionId, { summary: '所有者确认的摘要' }, 'owner');

  adapter.messagesByTalker[GROUP_TALKER] = [
    ...groupMessages(),
    {
      talker: GROUP_TALKER,
      messageId: 'm5',
      sentAt: messageTime(12),
      senderWxid: 'wxid_zhangsan',
      senderName: '张三',
      text: '下周六早上八点集合',
      isSelf: false,
    },
  ];
  queueExtraction(
    env.mockLlm,
    extractionMembers({
      A: { summary: '自动同步试图覆盖的摘要' },
      B: { summary: 'B 的新摘要' },
    }),
  );
  const second = await env.service.sync();
  assert.ok(second.impressionsUpdated >= 1);

  const afterTarget = env.store
    .listMemberImpressions(key)
    .find((item) => item.impressionId === target.impressionId);
  assert.ok(afterTarget);
  assert.equal(afterTarget.summary, '所有者确认的摘要');
  assert.equal(afterTarget.status, 'owner_edited');
  assert.equal(afterTarget.evidenceCount, 3);
});


test('deleteMember / purgeConversation：删除印象与清除会话', async (t) => {
  const env = await setup({
    adapter: new FakeWechat({
      conversations: [groupConversation()],
      messagesByTalker: { [GROUP_TALKER]: groupMessages() },
    }),
  });
  t.after(() => env.cleanup());
  queueExtraction(env.mockLlm);
  await env.service.sync();
  const key = chatConversationKey(ACCOUNT_ID, GROUP_TALKER);
  const [first] = env.store.listMemberImpressions(key);
  assert.ok(first);

  env.service.deleteMember(first.impressionId);
  assert.equal(env.store.getMemberImpression(first.impressionId), undefined);
  assert.throws(
    () => env.service.deleteMember(first.impressionId),
    (error) => error instanceof MomentsError && error.code === 'NOT_FOUND',
  );

  const removed = env.service.purgeConversation(key);
  assert.deepEqual(removed, { messages: 4, members: 1 });
  assert.equal(env.store.getChatConversation(key), undefined);
  assert.equal(env.store.countChatMessages(key), 0);
  assert.equal(env.store.countMemberImpressions(key), 0);
});

test('purgeAll：清空全部社交记忆数据', async (t) => {
  const env = await setup({
    adapter: new FakeWechat({
      conversations: [groupConversation()],
      messagesByTalker: { [GROUP_TALKER]: groupMessages() },
    }),
  });
  t.after(() => env.cleanup());
  queueExtraction(env.mockLlm);
  await env.service.sync();
  assert.ok(env.store.chatMemoryCounts().messages > 0);

  env.service.purgeAll();
  assert.deepEqual(env.store.chatMemoryCounts(), { conversations: 0, messages: 0, members: 0 });
  assert.equal(env.service.view().conversations.length, 0);
  assert.deepEqual(env.service.ideaSignals(), []);
  assert.equal(env.service.composeBrief(), '');
});
