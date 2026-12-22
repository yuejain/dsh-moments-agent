import { MomentsError } from '../../domain/result.js';
import type { PublishAttemptRecord, PublishVerification, TaskRecord } from '../../domain/types.js';
import type { PublisherContext } from './context.js';
import { snapshotFor } from './guards.js';
import { recordPublished } from './outcomes-store.js';

/** 核验已点击的发布结果；只有确认成功才把 UNCERTAIN 收敛为 PUBLISHED。 */
export async function verify(ctx: PublisherContext, attemptId: string): Promise<{ attempt: PublishAttemptRecord; verification: PublishVerification; task: TaskRecord; }> {
  const attempt = ctx.store.requireAttempt(attemptId);
  const task = ctx.store.requireTask(attempt.taskId);
  if (attempt.state === 'VERIFIED' || attempt.state === 'PUBLISHED') {
    const verification = attempt.verification ?? (await ctx.desktop.verify(attemptId));
    return { attempt, verification, task };
  }
  if (!['UNCERTAIN', 'PUBLISHING'].includes(attempt.state) && task.state !== 'PUBLISHING') {
    throw new MomentsError('CONFLICT', `尝试状态 ${attempt.state} 不允许核验`);
  }
  const verification = await ctx.desktop.verify(attemptId);
  if (verification.verified && task.state === 'UNCERTAIN') {
    const snapshot = snapshotFor(ctx, task);
    ctx.store.runInTransaction(() => {
      recordPublished(ctx, task.taskId, attemptId, snapshot, verification);
      ctx.store.updateAttempt(attemptId, { state: 'VERIFIED', verification, errorCode: null });
      ctx.store.transitionTask(task.taskId, {
        nextState: 'PUBLISHED',
        actor: 'system',
        reason: '人工核对/自动核验确认已发布',
        metadata: { attemptId },
      });
    });
    return {
      attempt: ctx.store.requireAttempt(attemptId),
      verification,
      task: ctx.store.requireTask(task.taskId),
    };
  }
  return { attempt, verification, task };
}

/**
   * 人工核对 UNCERTAIN：仅允许管理面调用。
   * resolution=PUBLISHED 表示人工在微信朋友圈确认已发布；FAILED 表示确认未发布。
   */
export function resolveUncertain(ctx: PublisherContext,
  attemptId: string,
  resolution: 'PUBLISHED' | 'FAILED',
  actor: 'owner',
  note: string,
): { attempt: PublishAttemptRecord; task: TaskRecord; } {
  const attempt = ctx.store.requireAttempt(attemptId);
  const task = ctx.store.requireTask(attempt.taskId);
  if (attempt.state !== 'UNCERTAIN' || task.state !== 'UNCERTAIN') {
    throw new MomentsError('CONFLICT', '只有 UNCERTAIN 状态的发布尝试可以人工核对');
  }
  const now = ctx.clock().toISOString();
  return {
    attempt: ctx.store.runInTransaction(() => {
      if (resolution === 'PUBLISHED') {
        const snapshot = snapshotFor(ctx, task);
        recordPublished(ctx, task.taskId, attemptId, snapshot, {
          verified: true,
          method: 'manual-owner-check',
          publishedAt: now,
          visibleText: null,
          imageCount: null,
          evidencePath: null,
          notes: [note],
        });
        ctx.store.transitionTask(task.taskId, {
          nextState: 'PUBLISHED',
          actor,
          reason: `人工核对确认已发布：${note}`,
          metadata: { attemptId },
        });
        ctx.store.updateAttempt(attemptId, {
          state: 'VERIFIED',
          verification: {
            verified: true,
            method: 'manual-owner-check',
            publishedAt: now,
            visibleText: null,
            imageCount: null,
            evidencePath: null,
            notes: [note],
          },
        });
      } else {
        ctx.store.transitionTask(task.taskId, {
          nextState: 'FAILED',
          actor,
          reason: `人工核对确认未发布：${note}`,
          metadata: { attemptId },
        });
        ctx.store.updateAttempt(attemptId, { state: 'FAILED', errorCode: 'MANUALLY_CONFIRMED_NOT_PUBLISHED' });
      }
      ctx.store.appendAudit({
        at: now,
        actor,
        action: 'uncertain_resolved',
        taskId: task.taskId,
        previousState: 'UNCERTAIN',
        nextState: resolution,
        reason: note,
        metadata: { attemptId },
      });
      return ctx.store.requireAttempt(attemptId);
    }),
    task: ctx.store.requireTask(task.taskId),
  };
}

/** 取消任务：已点击的发表不可取消。 */
export async function cancelTask(ctx: PublisherContext, taskId: string, actor: 'owner' | 'agent' | 'system', reason: string): Promise<TaskRecord> {
  const task = ctx.store.requireTask(taskId);
  if (['PUBLISHED', 'CANCELLED', 'EXPIRED', 'FAILED', 'UNCERTAIN'].includes(task.state)) {
    if (task.state === 'UNCERTAIN') {
      throw new MomentsError('UNCERTAIN_REQUIRES_MANUAL_CHECK', 'UNCERTAIN 任务不能取消，必须先人工核对是否已发布');
    }
    return task;
  }
  const attempts = ctx.store.listAttemptsForTask(taskId);
  const active = attempts.find((attempt) => ['PLANNED', 'PREPARING', 'PREPARED', 'PUBLISHING'].includes(attempt.state));
  if (active?.state === 'PUBLISHING') {
    throw new MomentsError('UNCERTAIN_REQUIRES_MANUAL_CHECK', '发布点击可能已发出，不能取消，必须核验结果');
  }
  if (active !== undefined) {
    try {
      await ctx.desktop.cancel(active.attemptId);
    } catch (error) {
      ctx.logger.warn('桌面执行器取消请求失败', {
        attemptId: active.attemptId,
        error: error instanceof Error ? error.message : 'unknown',
      });
    }
    ctx.store.updateAttempt(active.attemptId, { state: 'CANCELLED' });
  }
  return ctx.store.transitionTask(taskId, {
    nextState: 'CANCELLED',
    actor,
    reason,
    metadata: {},
  }).task;
}
