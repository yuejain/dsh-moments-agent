import type { ApprovalSnapshot } from '../../approval/approval-service.js';
import { buildSnapshot } from '../../approval/approval-service.js';
import { todayThreshold } from '../../brain/decision-engine.js';
import { MomentsError } from '../../domain/result.js';
import type { ApprovalRecord, PublishAttemptRecord, TaskRecord } from '../../domain/types.js';
import { isQuietHours } from '../../scheduler/time-policy.js';
import type { PublishPolicyContext } from '../publish-policy.js';
import type { PublisherContext } from './context.js';

export async function exclusive<T>(ctx: PublisherContext, operation: () => Promise<T>): Promise<T> {
  if (ctx.busy) throw new MomentsError('CONFLICT', '桌面执行中，请等待当前操作结束');
  ctx.busy = true;
  try { return await operation(); } finally { ctx.busy = false; }
}

export function assertTimeLimits(ctx: PublisherContext): void {
  const now = ctx.clock();
  const policy = ctx.config.policy;
  if (ctx.store.countPublishedSince(todayThreshold(now, policy.timeZone)) >= policy.dailyLimit) {
    throw new MomentsError('POLICY_DENIED', '已达到今日发布上限');
  }
  const last = ctx.store.latestPublishedAt();
  if (last && now.getTime() - new Date(last).getTime() < policy.minIntervalMinutes * 60_000) {
    throw new MomentsError('POLICY_DENIED', '距离上次发表未达到最小间隔');
  }
  if (isQuietHours(now, policy.quietHours, policy.timeZone)) {
    throw new MomentsError('POLICY_DENIED', '当前处于安静时段，禁止发表');
  }
}

export function snapshotFor(ctx: PublisherContext, task: TaskRecord): ApprovalSnapshot {
  const draft = ctx.store.requireCurrentDraft(task.taskId);
  const assets = ctx.store.listTaskAssets(task.taskId);
  const accountId = task.accountId;
  if (accountId === null || accountId === '') {
    throw new MomentsError('ACCOUNT_MISMATCH', '任务未绑定目标微信账号');
  }
  return buildSnapshot(task, draft.text, assets, accountId);
}

export function findApproval(ctx: PublisherContext, taskId: string, approvalId: string | null): ApprovalRecord {
  if (approvalId !== null) return ctx.store.requireApproval(approvalId);
  const approvals = ctx.store.listApprovalsForTask(taskId);
  const approved = approvals.find((item) => item.status === 'approved');
  if (approved === undefined) {
    throw new MomentsError('APPROVAL_REQUIRED', '任务没有已批准的审批记录');
  }
  return approved;
}

export async function policyContext(ctx: PublisherContext,
  task: TaskRecord,
  snapshot: ApprovalSnapshot,
  approval: ApprovalRecord | null,
): Promise<PublishPolicyContext> {
  const desktopHealth = await ctx.desktop.health();
  let wechatStatus = null;
  try {
    wechatStatus = await ctx.desktop.status();
  } catch {
    wechatStatus = null;
  }
  return {
    config: ctx.config,
    control: ctx.control,
    task,
    snapshot,
    approval,
    desktopHealth,
    wechatStatus,
    duplicateContentHash: ctx.store.getPublishedByContentHash(snapshot.contentHash) !== undefined,
    now: ctx.clock(),
  };
}

export function currentAttemptForPrepare(ctx: PublisherContext, taskId: string): PublishAttemptRecord | undefined {
  const attempts = ctx.store.listAttemptsForTask(taskId);
  return attempts.find((attempt) => attempt.state === 'PREPARED' || attempt.state === 'PLANNED' || attempt.state === 'PREPARING');
}
