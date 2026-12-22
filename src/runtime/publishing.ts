import type { ApprovalService } from '../approval/approval-service.js';
import { MomentsError } from '../domain/result.js';
import type { ApprovalRequestView, TaskRecord } from '../domain/types.js';
import type { Publisher } from '../publishing/publisher.js';
import { redactSecrets } from '../security/redaction.js';
import type { MomentsStore } from '../storage/store.js';
import type { RuntimeContext } from './bootstrap.js';

export async function requestApproval(ctx: RuntimeContext, taskId: string): Promise<{
  approval: ReturnType<MomentsStore['requireApproval']>;
  request: ApprovalRequestView;
  delivered: boolean;
}> {
  if (ctx.deps.store.requireTask(taskId).state === 'READY_TO_PUBLISH') {
    ctx.deps.store.transitionTask(taskId, { nextState: 'READY_FOR_APPROVAL', actor: 'owner', reason: '显式申请逐条审批' });
  }
  const task = ctx.deps.store.requireTask(taskId);
  if (task.state !== 'READY_FOR_APPROVAL') {
    throw new MomentsError('CONFLICT', `任务状态 ${task.state} 不允许申请审批`, {
      details: { taskId, state: task.state },
    });
  }
  const channel = ctx.deps.ownerChannel;
  const result = await ctx.approvalService.createForTask({
    taskId,
    channel,
    approvalChannel: channel.name === 'wechat_owner' ? 'wechat_owner' : channel.name === 'composite' ? 'wechat_owner' : 'manual_admin',
  });
  return {
    approval: result.approval,
    request: result.request,
    delivered: result.delivered,
  };
}

export function decideApproval(ctx: RuntimeContext,
  approvalId: string,
  action: 'approve' | 'reject',
  actor: 'wechat_owner' | 'manual_admin',
  reason?: string,
): ReturnType<ApprovalService['decide']> {
  const approval = ctx.deps.store.requireApproval(approvalId);
  ctx.approvalService.validateOwner(approval, actor, ctx.approvalService.ownerId());
  const result = ctx.approvalService.decide({ approvalId, action, actor, reason });
  ctx.deps.store.upsertMemory('episodic', `approval:${approvalId}`,
    JSON.stringify({ taskId: approval.taskId, action, feedback: redactSecrets(reason ?? '').slice(0, 500) }));
  return result;
}

export async function publish(ctx: RuntimeContext, taskId: string, approvalId?: string): Promise<ReturnType<Publisher['publish']>> {
  if (ctx.deps.config.publishMode === 'POLICY_AUTONOMOUS' &&
    ['READY_TO_PUBLISH', 'READY_FOR_APPROVAL', 'APPROVED', 'QUEUED'].includes(ctx.deps.store.requireTask(taskId).state)) {
    await ctx.publisher.prepare(taskId, 'owner');
  }
  return ctx.publisher.publish(taskId, approvalId ?? null, 'owner');
}

export function taskSummary(ctx: RuntimeContext, task: TaskRecord): Record<string, unknown> {
  const idea = ctx.deps.store.getIdeaByTask(task.taskId) ?? null;
  const draft = ctx.deps.store.getCurrentDraftForTask(task.taskId) ?? null;
  const assets = ctx.deps.store.listTaskAssets(task.taskId);
  const approvals = ctx.deps.store.listApprovalsForTask(task.taskId);
  const attempts = ctx.deps.store.listAttemptsForTask(task.taskId);
  return {
    task,
    idea,
    draft,
    assets: assets.map((asset) => ({
      assetId: asset.assetId,
      sha256: asset.sha256,
      mime: asset.mime,
      width: asset.width,
      height: asset.height,
      source: asset.source,
      license: asset.license,
    })),
    approval: approvals[0] ?? null,
    approvals,
    attempts,
    attempt: attempts[attempts.length - 1] ?? null,
  };
}

/** 管理客户端使用：任务详情（含图片任务、草稿版本与审计）。 */
export async function taskDetail(ctx: RuntimeContext, taskId: string): Promise<Record<string, unknown>> {
  const task = ctx.deps.store.requireTask(taskId);
  const summary = taskSummary(ctx, task);
  let preview: unknown = null;
  try {
    preview = ctx.deps.store.buildPreview(taskId);
  } catch {
    preview = null;
  }
  return {
    ...summary,
    preview,
    imageTasks: ctx.deps.store.listImageTasksByTask(taskId),
    draftVersions: summary.draft === null ? [] : ctx.deps.store.listDraftVersions((summary.draft as { draftId: string; }).draftId),
    audit: ctx.deps.store.listAudit({ taskId, limit: 100 }),
  };
}
