import assert from 'node:assert/strict';
import test from 'node:test';
import { HUMANIZE_STATE_SETTING } from '../../dist/publishing/humanize-scheduler.js';
import { desktopCalls, setupAutonomous } from '../helpers/autonomous-publish-fixtures.mjs';
import { MockDesktop } from '../helpers/mock.mjs';


test('免审批链路：切回 PREPARE_ONLY 后调度与直接发表均被拒绝', async () => {
  const setup = await setupAutonomous();
  try {
    setup.runtime.updatePublishMode({ mode: 'PREPARE_ONLY' });
    assert.equal(setup.runtime.publishModeView().mode, 'PREPARE_ONLY');

    const tick = await setup.runtime.humanizeTick();
    assert.equal(tick.acted, false);
    assert.equal(tick.action, 'blocked');
    assert.equal(tick.code, 'PUBLISH_MODE_DISABLED');
    assert.equal(setup.store.getSetting(HUMANIZE_STATE_SETTING), undefined, '不得产生排期');
    assert.equal(setup.desktop.calls.length, 0);

    // 仅准备模式仍允许准备，但发表请求必须被拒绝且不触碰点击端点。
    const prepared = await setup.runtime.prepareDesktop(setup.taskId);
    assert.equal(prepared.prepared, true);
    assert.equal(setup.store.requireTask(setup.taskId).state, 'PREPARED');
    await assert.rejects(
      () => setup.runtime.publish(setup.taskId),
      (error) => error.code === 'PUBLISH_MODE_DISABLED',
    );
    assert.equal(desktopCalls(setup, 'publish').length, 0);
    assert.equal(setup.store.requireTask(setup.taskId).state, 'PREPARED');
  } finally {
    setup.cleanup();
  }
});

test('免审批链路：系统暂停时调度与发表门禁生效，恢复后链路继续', async () => {
  const setup = await setupAutonomous();
  try {
    setup.runtime.controlAction('pause', 'test');
    const paused = await setup.runtime.humanizeTick();
    assert.equal(paused.acted, false);
    assert.equal(paused.action, 'blocked');
    assert.equal(paused.code, 'PAUSED');
    assert.equal(setup.store.getSetting(HUMANIZE_STATE_SETTING), undefined);
    assert.equal(setup.desktop.calls.length, 0);
    await assert.rejects(
      () => setup.runtime.prepareDesktop(setup.taskId),
      (error) => error.code === 'PAUSED',
    );

    setup.runtime.controlAction('resume', 'test');
    await setup.runtime.humanizeTick();
    const published = await setup.runtime.humanizeTick();
    assert.equal(published.action, 'published');
    assert.equal(setup.store.requireTask(setup.taskId).state, 'PUBLISHED');
    assert.equal(desktopCalls(setup, 'publish').length, 1);
  } finally {
    setup.cleanup();
  }
});

test('免审批链路：Kill Switch 生效时绝不排期或点击，解除后恢复', async () => {
  const setup = await setupAutonomous();
  try {
    setup.runtime.controlAction('kill', 'test');
    const killed = await setup.runtime.humanizeTick();
    assert.equal(killed.action, 'blocked');
    assert.equal(killed.code, 'KILL_SWITCH_ACTIVE');
    assert.equal(setup.desktop.calls.length, 0);
    assert.equal(setup.store.getSetting(HUMANIZE_STATE_SETTING), undefined);

    setup.runtime.controlAction('unkill', 'test');
    await setup.runtime.humanizeTick();
    const published = await setup.runtime.humanizeTick();
    assert.equal(published.action, 'published');
    assert.equal(desktopCalls(setup, 'publish').length, 1);
  } finally {
    setup.cleanup();
  }
});


test('免审批链路：达到每日上限时不排期，Publisher 二次校验也拒绝点击', async () => {
  const setup = await setupAutonomous({ config: { policy: { dailyLimit: 1 } } });
  try {
    const now = setup.clock.now();
    setup.store.insertPublished({
      postId: 'post_preexisting',
      taskId: 'task_preexisting',
      attemptId: 'att_preexisting',
      text: '一条与本次候选无关的历史内容，仅用于占满今日额度与间隔',
      visibility: 'PUBLIC',
      accountId: 'wxid_test',
      contentHash: 'f'.repeat(64),
      publishedAt: now.toISOString(),
      verified: true,
    });

    const tick = await setup.runtime.humanizeTick();
    assert.equal(tick.acted, false);
    assert.equal(tick.action, 'blocked');
    assert.equal(tick.code, 'DAILY_LIMIT');
    assert.equal(JSON.parse(setup.store.getSetting(HUMANIZE_STATE_SETTING)).entries.length, 0, '不得产生排期');
    assert.equal(setup.desktop.calls.length, 0);
    // 下一次可发时间应指向次日活跃时段开始（09:00 Asia/Shanghai）。
    assert.equal(tick.nextEligibleAt, '2026-10-21T01:00:00.000Z');

    // 即使绕过调度器直接准备并发表，Publisher 的 assertTimeLimits 也必须拒绝。
    const prepared = await setup.runtime.prepareDesktop(setup.taskId);
    assert.equal(prepared.prepared, true);
    await assert.rejects(
      () => setup.runtime.publish(setup.taskId),
      (error) => error.code === 'POLICY_DENIED',
    );
    assert.equal(desktopCalls(setup, 'publish').length, 0);
    assert.equal(setup.store.requireTask(setup.taskId).state, 'PREPARED');
  } finally {
    setup.cleanup();
  }
});

test('免审批链路：最小间隔（含与 humanize 取较大值）未到时不发送，到期后正常发表', async () => {
  const setup = await setupAutonomous({ config: { policy: { minIntervalMinutes: 60 } } });
  try {
    const now = setup.clock.now();
    const lastPublishedAt = new Date(now.getTime() - 30 * 60_000).toISOString();
    setup.store.insertPublished({
      postId: 'post_recent',
      taskId: 'task_recent',
      attemptId: 'att_recent',
      text: '上一条已发布内容，用于验证最小间隔门禁（与候选文本不相同）',
      visibility: 'PUBLIC',
      accountId: 'wxid_test',
      contentHash: 'e'.repeat(64),
      publishedAt: lastPublishedAt,
      verified: true,
    });

    const blocked = await setup.runtime.humanizeTick();
    assert.equal(blocked.action, 'blocked');
    assert.equal(blocked.code, 'MIN_INTERVAL');
    assert.equal(setup.desktop.calls.length, 0);
    assert.equal(JSON.parse(setup.store.getSetting(HUMANIZE_STATE_SETTING)).entries.length, 0, '不得产生排期');

    // 间隔（60 分钟）到期后：排期 -> 发表成功。
    setup.clock.advance(61 * 60);
    assert.equal(setup.store.requireTask(setup.taskId).state, 'READY_TO_PUBLISH');
    const scheduled = await setup.runtime.humanizeTick();
    assert.equal(scheduled.action, 'scheduled');
    const published = await setup.runtime.humanizeTick();
    assert.equal(published.action, 'published');
    assert.equal(desktopCalls(setup, 'publish').length, 1);
    assert.equal(setup.store.listPublished(10).length, 2, '历史已发布记录 + 本次发布');
  } finally {
    setup.cleanup();
  }
});


test('免审批链路：执行器未 --allow-publish 或微信未就绪时不排期', async () => {
  const noPublish = await setupAutonomous({ desktop: new MockDesktop({ health: { allowPublish: false } }) });
  try {
    const result = await noPublish.runtime.humanizeTick();
    assert.equal(result.action, 'blocked');
    assert.equal(result.code, 'PUBLISH_MODE_DISABLED');
    assert.equal(noPublish.desktop.calls.length, 0);
  } finally {
    noPublish.cleanup();
  }

  const wechatDown = await setupAutonomous({
    desktop: new MockDesktop({ health: { allowPublish: true }, status: { running: false, loggedIn: false, accountId: null } }),
  });
  try {
    const result = await wechatDown.runtime.humanizeTick();
    assert.equal(result.action, 'blocked');
    assert.equal(result.code, 'WECHAT_NOT_READY');
    assert.equal(wechatDown.desktop.calls.length, 0);
  } finally {
    wechatDown.cleanup();
  }
});

test('免审批链路：桌面登录账号与任务绑定账号不一致时不排期', async () => {
  const desktop = new MockDesktop({ health: { allowPublish: true } });
  const setup = await setupAutonomous({ desktop });
  try {
    desktop.statusValue = { ...desktop.statusValue, accountId: 'wxid_other' };
    const result = await setup.runtime.humanizeTick();
    assert.equal(result.action, 'blocked');
    assert.equal(result.code, 'ACCOUNT_MISMATCH');
    assert.equal(setup.desktop.calls.length, 0);
    assert.equal(setup.store.listPublished(10).length, 0);
  } finally {
    setup.cleanup();
  }
});

test('免审批链路：审核后内容被篡改时到点拒绝点击并转人工', async () => {
  const setup = await setupAutonomous();
  try {
    await setup.runtime.humanizeTick(); // 排期
    const draft = setup.store.requireCurrentDraft(setup.taskId);
    setup.store.updateDraftText(draft.draftId, `${draft.text}（被篡改）`, 'c'.repeat(64), draft.tone);

    const result = await setup.runtime.humanizeTick();
    assert.notEqual(result.action, 'published');
    assert.equal(desktopCalls(setup, 'publish').length, 0);
    assert.equal(setup.store.requireTask(setup.taskId).state, 'READY_TO_PUBLISH');
    assert.equal(setup.store.listPublished(10).length, 0);
    const failed = setup.store.listAudit({ taskId: setup.taskId, action: 'humanize_failed' });
    assert.equal(failed.length, 1);
    assert.equal(failed[0].metadata.code, 'CONTENT_CHANGED');
    assert.equal(setup.runtime.humanizeStatus().queue.filter((entry) => !entry.exhausted).length, 0, '内容变化后旧排期必须清除');
  } finally {
    setup.cleanup();
  }
});
