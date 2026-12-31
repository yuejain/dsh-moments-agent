import test from 'node:test';
import assert from 'node:assert/strict';
import { setupApproved } from '../helpers/flow.mjs';

test('The panel shares one desktop observation per refresh and never reuses it for account verification', async t => {
  const ctx = await setupApproved({config:{wechatAgent:{ account: '', enabled: false }}});
  t.after(() => ctx.cleanup());
  const status = t.mock.method(ctx.desktop, 'status');
  const first = await ctx.runtime.workspace();
  assert.equal(status.mock.callCount(), 1);
  assert.equal(first.status.accountId, ctx.desktop.statusValue.accountId);
  ctx.desktop.statusValue = { ...ctx.desktop.statusValue, loggedIn: false, accountId: null };
  assert.equal(await ctx.runtime.resolveAccountId(), null);
  assert.equal(status.mock.callCount(), 2);
  const next = await ctx.runtime.workspace();
  assert.equal(status.mock.callCount(), 3);
  assert.equal(next.status.accountId, null);
  assert.notEqual(next.health.wechatChannel.status, 'ok');
});

test('Task list batches related rows and keeps asset positions, approvals and attempts in order', async t => {
  const ctx = await setupApproved();
  t.after(() => ctx.cleanup());
  const { runtime, store, taskId } = ctx;
  await runtime.prepareDesktop(taskId);
  const task = store.requireTask(taskId);
  const old = store.listApprovalsForTask(taskId)[0];
  store.insertApproval({ ...old, approvalId: 'archived', nonce: 'old', status: 'superseded', createdAt: '2020-01-01T00:00:00Z' });
  for (const position of [2, 1]) {
    const id = 'image-' + position;
    store.insertAsset({ assetId: id, sha256: String(position).repeat(64), path: id + '.png', mime:'image/png',
      width: 4, height: 4, bytes: 16, source: 'local_import', license: 'owner', prompt: '', provider:'local',
      model: '', imageTaskId: null, perceptualHash: '', createdAt: task.createdAt });
    store.linkAssetToTask(taskId, id, position);
  }
  for (let i = 0; i < 99; i++) store.createTask('batch-' + i);
  const count = t.mock.method(store.context.driver, 'prepare');
  const list = await runtime.listTaskSummaries(100);
  assert.equal(count.mock.callCount(), 6);
  assert.equal(list.length, 100);
  const row = list.find(item => item.task.taskId === taskId);
  assert.deepEqual(row.idea, store.getIdeaByTask(taskId));
  assert.deepEqual(row.draft, store.getCurrentDraftForTask(taskId));
  assert.deepEqual(row.approvals, store.listApprovalsForTask(taskId));
  assert.deepEqual(row.approval, old);
  assert.deepEqual(row.attempts, store.listAttemptsForTask(taskId));
  assert.deepEqual(row.attempt, row.attempts.at(-1) ?? null);
  assert.deepEqual(row.assets.map(item => item.assetId), ['image-1','image-2']);
  assert.ok(row.assets.every(item => !('path' in item)));
  const empty = list.find(item => item.task.taskId === 'batch-0');
  assert.equal(empty.draft, null);
  assert.deepEqual(empty.assets, []);
  assert.equal(empty.approval, null);
  assert.equal(empty.attempt, null);
});

test('Slow image checks leave the workspace usable, share in-flight detection and recover on refresh', async t => {
  const ctx = await setupApproved();
  t.after(() => ctx.cleanup());
  let finish;
  const pending = new Promise(resolve => { finish = resolve; });
  const read = t.mock.method(ctx.image, 'listCapabilities', () => pending);
  const [one, two] = await Promise.all([ctx.runtime.workspace(), ctx.runtime.health()]);
  assert.equal(one.health.images.status, 'degraded');
  assert.match(two.images.message, /正在检测/);
  assert.equal(read.mock.callCount(), 1);
  assert.equal(one.tasks[0].task.taskId, ctx.taskId);
  finish([{provider: 'local_illustration', available: true, supportsGeneration: true, requiresUserAction: false}]);
  await new Promise(resolve => setImmediate(resolve));
  assert.equal((await ctx.runtime.health()).images.status, 'ok');
});
