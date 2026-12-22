import { MomentsError } from '../../domain/result.js';
import { assertPublishDecision } from '../publish-policy.js';
import type { PublisherContext } from './context.js';
import { assertTimeLimits, findApproval, policyContext, snapshotFor } from './guards.js';
import { markUncertain, recordPublished } from './outcomes-store.js';
import { type PublishOutcome, mapDesktopErrorCode } from './outcomes.js';

export async function publishExclusive(ctx: PublisherContext, taskId: string, approvalId: string | null, actor: string): Promise<PublishOutcome> {
  const task = ctx.store.requireTask(taskId);
  if (task.state === 'PUBLISHED') {
    const published = ctx.store.listAttemptsForTask(taskId).find((attempt) => attempt.state === 'VERIFIED' || attempt.state === 'PUBLISHED');
    if (published !== undefined) {
      return {
        attempt: published,
        task,
        submitted: true,
        verified: true,
        uncertain: false,
        message: '任务已发布（幂等返回）',
      };
    }
  }
  if (task.state === 'UNCERTAIN') {
    throw new MomentsError('UNCERTAIN_REQUIRES_MANUAL_CHECK', '任务处于 UNCERTAIN，禁止再次自动发表');
  }
  if (task.state !== 'PREPARED') {
    throw new MomentsError('CONFLICT', `任务状态 ${task.state} 不允许发表，请先准备`, {
      details: { taskId, state: task.state },
    });
  }
  const snapshot = snapshotFor(ctx, task);
  const approval = ctx.config.publishMode === 'APPROVAL_REQUIRED' ? findApproval(ctx, taskId, approvalId) : null;
  const attempts = ctx.store.listAttemptsForTask(taskId);
  const attempt = attempts.find((item) => item.state === 'PREPARED');
  if (attempt === undefined) {
    throw new MomentsError('CONFLICT', '没有已准备完成的发布尝试，请先调用 moments_prepare_desktop');
  }
  if (attempt.mode !== ctx.config.publishMode) {
    throw new MomentsError('CONFLICT', '准备后发表模式发生变化，请取消旧尝试并重新准备');
  }
  if (attempt.contentHash !== snapshot.contentHash) {
    throw new MomentsError('CONTENT_CHANGED', '准备后内容发生变化，必须重新准备并重新审批');
  }
  const context = await policyContext(ctx, task, snapshot, approval);
  assertPublishDecision(ctx.policy.evaluatePublish(context));
  assertTimeLimits(ctx);

  // 先核销审批，再点击；核销失败则不点击。
  ctx.store.runInTransaction(() => {
    if (approval) ctx.approvalService.consumeForPublish({
      approvalId: approval.approvalId,
      taskId,
      snapshot,
      now: ctx.clock(),
    });
    ctx.store.updateAttempt(attempt.attemptId, { state: 'PUBLISHING' });
    ctx.store.transitionTask(taskId, {
      nextState: 'PUBLISHING',
      actor,
      reason: approval ? '所有者授权发表，核销审批' : '按所有者选择的免审批模式发表已审核内容',
      metadata: {
        attemptId: attempt.attemptId,
        approvalId: approval?.approvalId ?? null,
        publishMode: ctx.config.publishMode,
        contentHash: snapshot.contentHash,
      },
    });
  });

  let result;
  try {
    result = await ctx.desktop.publish({
      taskId,
      attemptId: attempt.attemptId,
      contentHash: snapshot.contentHash,
      accountId: snapshot.accountId,
      approvalId: approval?.approvalId ?? '',
      publishMode: ctx.config.publishMode,
    });
  } catch (error) {
    // 请求可能已经到达执行器并点击；无法确认，必须 UNCERTAIN。
    markUncertain(ctx, taskId, attempt.attemptId, error instanceof Error ? error.message : '桌面执行器调用异常');
    throw new MomentsError(
      'UNCERTAIN_REQUIRES_MANUAL_CHECK',
      '发表请求异常中断，无法确认是否已点击；已标记 UNCERTAIN，禁止自动重试，请人工核对朋友圈',
      { details: { attemptId: attempt.attemptId } },
    );
  }

  if (result.submitted && result.verified) {
    const published = recordPublished(ctx, taskId, attempt.attemptId, snapshot, result.verification);
    const updated = ctx.store.transitionTask(taskId, {
      nextState: 'PUBLISHED',
      actor: 'desktop',
      reason: '发表并核验成功',
      metadata: { attemptId: attempt.attemptId, postId: published.postId },
    });
    ctx.store.updateAttempt(attempt.attemptId, {
      state: 'VERIFIED',
      screenshotPath: result.screenshotPath,
      verification: result.verification,
      errorCode: null,
    });
    return {
      attempt: ctx.store.requireAttempt(attempt.attemptId),
      task: updated.task,
      submitted: true,
      verified: true,
      uncertain: false,
      message: result.message || '已发表并核验成功',
    };
  }

  if (result.submitted) {
    markUncertain(ctx, taskId, attempt.attemptId, result.message || '已点击发表但无法核验');
    return {
      attempt: ctx.store.requireAttempt(attempt.attemptId),
      task: ctx.store.requireTask(taskId),
      submitted: true,
      verified: false,
      uncertain: true,
      message: result.message || '已点击发表但无法确认结果，进入 UNCERTAIN',
    };
  }

  ctx.store.updateAttempt(attempt.attemptId, { state: 'FAILED', errorCode: result.errorCode });
  try {
    ctx.store.transitionTask(taskId, {
      nextState: 'FAILED',
      actor: 'desktop',
      reason: result.message || '发表前停止',
      metadata: { attemptId: attempt.attemptId, errorCode: result.errorCode },
      patch: { errorCode: result.errorCode, errorMessage: result.message },
    });
  } catch {
    // 保持原始失败返回
  }
  throw new MomentsError(mapDesktopErrorCode(result.errorCode), result.message || '发表失败（未点击）', {
    details: { attemptId: attempt.attemptId, errorCode: result.errorCode },
  });
}
