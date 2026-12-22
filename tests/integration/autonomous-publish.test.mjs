/**
 * 免审批自动发布链路（POLICY_AUTONOMOUS）端到端集成测试。
 *
 * 覆盖目标：证明“审核通过 -> 拟人化调度 -> Publisher.prepare -> Publisher.publish
 * -> 桌面执行器（Mock 替身）-> 核验 PUBLISHED”这条最终链路在无逐条审批时可用，
 * 且所有阻断门禁仍然生效。
 *
 * 本测试只使用 Mock LLM / Mock 所有者通道 / Mock 桌面执行器 / 临时 SQLite：
 * 不访问真实模型、微信、GUI 或网络桌面执行器，不发表任何真实内容。
 */

import assert from 'node:assert/strict';
import test from 'node:test';
import { desktopCalls, recordTransitions, setupAutonomous } from '../helpers/autonomous-publish-fixtures.mjs';
import { MockDesktop } from '../helpers/mock.mjs';


test('免审批链路：POLICY_AUTONOMOUS 审核通过直接进入 READY_TO_PUBLISH，不创建审批', async () => {
  const setup = await setupAutonomous();
  try {
    assert.equal(setup.reviewed.passed, true);
    const task = setup.store.requireTask(setup.taskId);
    assert.equal(task.state, 'READY_TO_PUBLISH');
    assert.equal(task.approvalId, null);
    assert.equal(task.accountId, 'wxid_test');
    assert.equal(typeof task.contentHash, 'string');
    assert.equal(task.contentHash.length, 64);
    assert.equal(typeof task.assetManifestHash, 'string');
    assert.equal(setup.store.listApprovalsForTask(setup.taskId).length, 0, '不得伪造人工审批记录');
    assert.equal(setup.store.listPendingApprovals(10).length, 0);
    assert.ok(setup.store.listOpenTasks(10).some((item) => item.taskId === setup.taskId));

    const audit = setup.store.listAudit({ taskId: setup.taskId, action: 'draft_reviewed' });
    assert.equal(audit.length, 1);
    assert.equal(audit[0].nextState, 'READY_TO_PUBLISH');
    assert.equal(audit[0].metadata.contentHash, task.contentHash);
  } finally {
    setup.cleanup();
  }
});


test('免审批链路：调度 tick 触发 prepare->publish，状态 QUEUED->PREPARING->PREPARED->PUBLISHING->PUBLISHED', async () => {
  const setup = await setupAutonomous();
  try {
    const transitions = recordTransitions(setup);

    // 在桌面执行器被调用的瞬间记录当时的任务/尝试状态，证明调用时序而非事后推断。
    const atDesktopCall = [];
    const desktop = setup.desktop;
    const originalPrepare = desktop.prepare.bind(desktop);
    const originalPublish = desktop.publish.bind(desktop);
    desktop.prepare = async (request) => {
      atDesktopCall.push({
        phase: 'prepare',
        taskState: setup.store.requireTask(setup.taskId).state,
        attemptStates: setup.store.listAttemptsForTask(setup.taskId).map((attempt) => attempt.state),
        request,
      });
      return originalPrepare(request);
    };
    desktop.publish = async (request) => {
      atDesktopCall.push({
        phase: 'publish',
        taskState: setup.store.requireTask(setup.taskId).state,
        attemptStates: setup.store.listAttemptsForTask(setup.taskId).map((attempt) => attempt.state),
        request,
      });
      return originalPublish(request);
    };

    // tick 1：只排期，不改变任务状态、不触碰桌面执行器。
    const scheduled = await setup.runtime.humanizeTick();
    assert.equal(scheduled.acted, true);
    assert.equal(scheduled.action, 'scheduled');
    assert.equal(scheduled.taskId, setup.taskId);
    assert.equal(setup.store.requireTask(setup.taskId).state, 'READY_TO_PUBLISH');
    assert.equal(setup.desktop.calls.length, 0);
    assert.equal(setup.store.listAttemptsForTask(setup.taskId).length, 0);
    const queue = setup.runtime.humanizeStatus().queue;
    assert.equal(queue.length, 1);
    assert.equal(queue[0].taskId, setup.taskId);
    assert.equal(queue[0].approvalId, null);

    // tick 2：到点执行 prepare + publish。
    const published = await setup.runtime.humanizeTick();
    assert.equal(published.acted, true);
    assert.equal(published.action, 'published');
    assert.equal(published.uncertain, false);
    assert.equal(published.taskId, setup.taskId);

    // 状态序列必须逐级经过 QUEUED（准备前入队）-> PREPARING -> PREPARED -> PUBLISHING -> PUBLISHED。
    assert.deepEqual(
      transitions.map((item) => `${item.from}->${item.to}`),
      ['READY_TO_PUBLISH->QUEUED', 'QUEUED->PREPARING', 'PREPARING->PREPARED', 'PREPARED->PUBLISHING', 'PUBLISHING->PUBLISHED'],
    );
    assert.equal(transitions[1].actor, 'humanize');
    assert.equal(transitions[3].actor, 'humanize');
    assert.equal(transitions[2].actor, 'desktop');
    assert.equal(transitions[4].actor, 'desktop');

    // prepare / publish 的调用顺序与时序状态。
    assert.deepEqual(atDesktopCall.map((item) => item.phase), ['prepare', 'publish']);
    assert.equal(atDesktopCall[0].taskState, 'PREPARING');
    assert.deepEqual(atDesktopCall[0].attemptStates, ['PREPARING']);
    assert.equal(atDesktopCall[1].taskState, 'PUBLISHING');
    assert.deepEqual(atDesktopCall[1].attemptStates, ['PUBLISHING']);

    // 免审批：publish 请求 approvalId 为空串、模式为第三档；准备请求携带审核快照哈希与绑定账号。
    const publishRequest = atDesktopCall[1].request;
    assert.equal(publishRequest.approvalId, '');
    assert.equal(publishRequest.publishMode, 'POLICY_AUTONOMOUS');
    assert.equal(publishRequest.contentHash, setup.store.requireTask(setup.taskId).contentHash);
    assert.equal(publishRequest.accountId, 'wxid_test');
    assert.equal(atDesktopCall[0].request.contentHash, publishRequest.contentHash);
    assert.equal(atDesktopCall[0].request.accountId, 'wxid_test');

    // 最终任务 / 尝试 / 已发布记录。
    const task = setup.store.requireTask(setup.taskId);
    assert.equal(task.state, 'PUBLISHED');
    const attempts = setup.store.listAttemptsForTask(setup.taskId);
    assert.equal(attempts.length, 1);
    const attempt = attempts[0];
    assert.equal(attempt.state, 'VERIFIED');
    assert.equal(attempt.approvalId, null);
    assert.equal(attempt.mode, 'POLICY_AUTONOMOUS');
    assert.equal(attempt.contentHash, task.contentHash);
    assert.equal(attempt.accountId, 'wxid_test');
    assert.equal(attempt.verification?.verified, true);

    const posts = setup.store.listPublished(10);
    assert.equal(posts.length, 1);
    assert.equal(posts[0].taskId, setup.taskId);
    assert.equal(posts[0].attemptId, attempt.attemptId);
    assert.equal(posts[0].contentHash, task.contentHash);
    assert.equal(posts[0].accountId, 'wxid_test');
    assert.equal(posts[0].verified, true);
    assert.equal(setup.store.listApprovalsForTask(setup.taskId).length, 0, '免审批不应产生审批记录');
    assert.equal(setup.desktop.calls.filter((call) => call.method === 'publish').length, 1);

    // 重复调用：核验幂等、再次 tick / 再次 publish 都不会重复点击。
    assert.equal((await setup.runtime.verify(attempt.attemptId)).verification.verified, true);
    assert.equal((await setup.runtime.publish(setup.taskId)).verified, true);
    const idle = await setup.runtime.humanizeTick();
    assert.notEqual(idle.action, 'published');
    assert.equal(setup.desktop.calls.filter((call) => call.method === 'publish').length, 1);
    assert.equal(setup.store.listPublished(10).length, 1);
    assert.equal(setup.runtime.humanizeStatus().today.published, 1);
  } finally {
    setup.cleanup();
  }
});


test('免审批链路：发表结果 UNCERTAIN 后下一 tick 不重发，转人工核对', async () => {
  const desktop = new MockDesktop({
    health: { allowPublish: true },
    publishResult: {
      submitted: true,
      verified: false,
      uncertain: true,
      screenshotPath: null,
      verification: null,
      errorCode: 'UNCERTAIN',
      message: '已点击但无法核验',
    },
  });
  const setup = await setupAutonomous({ desktop });
  try {
    await setup.runtime.humanizeTick(); // 排期
    const result = await setup.runtime.humanizeTick(); // 执行 -> UNCERTAIN
    assert.equal(result.acted, true);
    assert.equal(result.action, 'uncertain');
    assert.equal(result.uncertain, true);
    assert.equal(setup.store.requireTask(setup.taskId).state, 'UNCERTAIN');
    assert.equal(desktopCalls(setup, 'publish').length, 1);
    assert.equal(setup.store.listPublished(10).length, 0);
    assert.equal(setup.store.listAttemptsForTask(setup.taskId)[0].state, 'UNCERTAIN');
    const queueAfterUncertain = setup.runtime.humanizeStatus().queue;
    assert.equal(
      queueAfterUncertain.filter((entry) => !entry.exhausted).length,
      0,
      'UNCERTAIN 后不得保留可执行的排期',
    );
    assert.equal(
      setup.channel.sent.some((item) => String(item.text).includes('人工核对')),
      true,
      '必须通知所有者人工核对',
    );

    // 下一 tick（跨过活跃时段与一个完整周期）不得再次准备/点击。
    setup.clock.advance(24 * 3600);
    const later = await setup.runtime.humanizeTick();
    assert.notEqual(later.action, 'published');
    assert.equal(desktopCalls(setup, 'publish').length, 1, 'UNCERTAIN 后永不自动重试');
    assert.equal(desktopCalls(setup, 'prepare').length, 1);
    assert.equal(setup.store.requireTask(setup.taskId).state, 'UNCERTAIN');
    assert.equal(
      setup.store.listAudit({ taskId: setup.taskId, action: 'humanize_published' }).length,
      0,
    );
    const failed = setup.store.listAudit({ taskId: setup.taskId, action: 'humanize_failed' });
    assert.equal(failed.length, 1);
    assert.equal(failed[0].metadata.uncertain, true);

    // 防御纵深：直接调用 Publisher 也拒绝再次发表。
    await assert.rejects(
      () => setup.runtime.publish(setup.taskId),
      (error) => error.code === 'UNCERTAIN_REQUIRES_MANUAL_CHECK',
    );
    assert.equal(desktopCalls(setup, 'publish').length, 1);
  } finally {
    setup.cleanup();
  }
});
