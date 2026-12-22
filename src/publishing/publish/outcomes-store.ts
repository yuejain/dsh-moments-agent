import type { ApprovalSnapshot } from '../../approval/approval-service.js';
import { newId } from '../../domain/ids.js';
import type { PublishedPostRecord, PublishVerification } from '../../domain/types.js';
import type { PublisherContext } from './context.js';

export function markUncertain(ctx: PublisherContext, taskId: string, attemptId: string, message: string): void {
  ctx.store.updateAttempt(attemptId, { state: 'UNCERTAIN', errorCode: 'UNCERTAIN' });
  try {
    ctx.store.transitionTask(taskId, {
      nextState: 'UNCERTAIN',
      actor: 'desktop',
      reason: `发表结果不确定：${message}`,
      metadata: { attemptId },
    });
  } catch (error) {
    ctx.logger.error('无法将任务标记为 UNCERTAIN', {
      taskId,
      error: error instanceof Error ? error.message : 'unknown',
    });
  }
  ctx.store.appendAudit({
    at: ctx.clock().toISOString(),
    actor: 'desktop',
    action: 'publish_uncertain',
    taskId,
    previousState: 'PUBLISHING',
    nextState: 'UNCERTAIN',
    reason: message,
    metadata: { attemptId, instruction: '禁止自动重新发表，必须人工核对朋友圈' },
  });
}

export function recordPublished(ctx: PublisherContext,
  taskId: string,
  attemptId: string,
  snapshot: ApprovalSnapshot,
  verification: PublishVerification | null,
): PublishedPostRecord {
  const existing = ctx.store.getPublishedByAttempt(attemptId);
  if (existing !== undefined) return existing;
  const post: PublishedPostRecord = {
    postId: newId('post'),
    taskId,
    attemptId,
    text: snapshot.text,
    visibility: snapshot.visibility,
    accountId: snapshot.accountId,
    contentHash: snapshot.contentHash,
    publishedAt: verification?.publishedAt ?? ctx.clock().toISOString(),
    verified: verification?.verified === true,
  };
  ctx.store.insertPublished(post);
  return post;
}
