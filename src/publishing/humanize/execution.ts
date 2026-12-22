import { MomentsError } from '../../domain/result.js';
import { evaluateHumanizeCandidate, type HumanizeEvaluation } from '../humanize-policy.js';
import { buildCandidate, contextData, controlState, desktopState } from './candidates.js';
import type { SchedulerContext } from './context.js';
import {
  type HumanizePersistedState,
  type HumanizeQueueEntry,
  type HumanizeTickResult,
  NO_RETRY_CODES,
} from './contracts.js';
import { handleFailure } from './failures.js';
import { audit, notify, removeEntry, saveState } from './queue.js';
import { base } from './tick.js';

export function hasUncertainAttempt(ctx: SchedulerContext, taskId: string): boolean {
  return ctx.deps.store
    .listAttemptsForTask(taskId)
    .some((attempt) => attempt.state === 'UNCERTAIN' || attempt.state === 'PUBLISHING');
}

export async function executeEntry(ctx: SchedulerContext,
  state: HumanizePersistedState,
  entry: HumanizeQueueEntry,
  now: Date,
): Promise<HumanizeTickResult> {
  const task = ctx.deps.store.getTask(entry.taskId);
  if (task === undefined) {
    removeEntry(state, entry.taskId);
    saveState(ctx, state);
    return base(ctx, { action: 'blocked', taskId: entry.taskId, code: 'TASK_MISSING', reason: '任务已不存在' });
  }
  const candidate = buildCandidate(ctx, task, entry.attempts, entry.lastFailureAt ?? null);
  const desktop = await desktopState(ctx);
  const evaluation = evaluateHumanizeCandidate({
    now,
    config: ctx.deps.config,
    env: ctx.env,
    control: controlState(ctx),
    desktop,
    candidate,
    ...contextData(ctx, now),
    random: ctx.random,
  });
  if (!evaluation.allowed) {
    return handleBlockedEntry(ctx, state, entry, now, evaluation);
  }
  entry.lastError = null;
  try {
    await ctx.deps.publisher.prepare(entry.taskId, 'humanize');
    const outcome = await ctx.deps.publisher.publish(entry.taskId, entry.approvalId, 'humanize');
    if (outcome.uncertain || outcome.task.state === 'UNCERTAIN') {
      return await handleFailure(ctx,
        state,
        entry,
        now,
        new MomentsError('UNCERTAIN_REQUIRES_MANUAL_CHECK', outcome.message || '已点击发表但无法确认结果'),
      );
    }
    removeEntry(state, entry.taskId);
    state.lastError = null;
    state.lastAction = {
      at: now.toISOString(),
      action: 'humanize_published',
      taskId: entry.taskId,
      code: 'OK',
      reason: '已按拟人化节奏发表并核验成功',
    };
    audit(ctx, 'humanize_published', entry.taskId, '已按拟人化节奏发表并核验成功', {
      attempts: entry.attempts + 1,
      delaySeconds: entry.delaySeconds,
      verified: outcome.verified,
    });
    saveState(ctx, state);
    return base(ctx, {
      acted: true,
      action: 'published',
      taskId: entry.taskId,
      code: 'OK',
      reason: '已按拟人化节奏发表并核验成功',
      delaySeconds: entry.delaySeconds,
      scheduledAt: entry.scheduledAt,
      attempts: entry.attempts + 1,
    });
  } catch (error) {
    return handleFailure(ctx, state, entry, now, error);
  }
}

/** 到点时条件已不满足：需要人工的放弃；时间/执行器类条件则顺延。 */
export function handleBlockedEntry(ctx: SchedulerContext,
  state: HumanizePersistedState,
  entry: HumanizeQueueEntry,
  now: Date,
  evaluation: HumanizeEvaluation,
): HumanizeTickResult {
  if (NO_RETRY_CODES.has(evaluation.code)) {
    removeEntry(state, entry.taskId);
    state.lastError = {
      at: now.toISOString(),
      taskId: entry.taskId,
      code: evaluation.code,
      message: evaluation.reason,
    };
    state.lastAction = {
      at: now.toISOString(),
      action: 'humanize_skipped',
      taskId: entry.taskId,
      code: evaluation.code,
      reason: evaluation.reason,
    };
    audit(ctx, 'humanize_skipped', entry.taskId, `放弃拟人化自动发送：${evaluation.reason}`, {
      code: evaluation.code,
      codes: evaluation.codes,
      attempts: entry.attempts,
    });
    if (evaluation.code === 'UNCERTAIN_REQUIRES_MANUAL_CHECK') {
      void notify(ctx,
        `【朋友圈自动发送-需人工核对】任务 ${entry.taskId} 可能已点击但无法确认。系统不会自动重试，请人工核对朋友圈。`,
      );
    } else if (evaluation.code === 'PUBLISH_MODE_DISABLED' || evaluation.code === 'ACCOUNT_MISMATCH') {
      void notify(ctx,
        `【朋友圈自动发送已放弃】任务 ${entry.taskId}：${evaluation.reason}。请到本机管理页查看状态，不会自动重试。`,
      );
    }
    saveState(ctx, state);
    return base(ctx, {
      action: 'blocked',
      taskId: entry.taskId,
      code: evaluation.code,
      reason: evaluation.reason,
      attempts: entry.attempts,
      uncertain: evaluation.code === 'UNCERTAIN_REQUIRES_MANUAL_CHECK',
    });
  }
  const nextAt = evaluation.nextEligibleAt ?? new Date(now.getTime() + 60_000).toISOString();
  const changedReason = entry.lastError !== `${evaluation.code}:${evaluation.reason}`;
  entry.lastError = `${evaluation.code}:${evaluation.reason}`;
  entry.scheduledAt = nextAt;
  if (changedReason) {
    audit(ctx, 'humanize_skipped', entry.taskId, `拟人化自动发送顺延：${evaluation.reason}`, {
      code: evaluation.code,
      nextScheduledAt: nextAt,
      attempts: entry.attempts,
    });
  }
  saveState(ctx, state);
  return base(ctx, {
    action: 'blocked',
    taskId: entry.taskId,
    code: evaluation.code,
    reason: `顺延：${evaluation.reason}`,
    scheduledAt: nextAt,
    nextEligibleAt: nextAt,
    attempts: entry.attempts,
  });
}
