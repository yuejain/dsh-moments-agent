import { MomentsError } from '../../domain/result.js';
import { redactSecrets } from '../../security/redaction.js';
import { retryBackoffSeconds } from '../humanize-policy.js';
import type { SchedulerContext } from './context.js';
import {
  type HumanizeAction,
  type HumanizePersistedState,
  type HumanizeQueueEntry,
  type HumanizeTickResult,
  TERMINAL_TASK_STATES,
} from './contracts.js';
import { hasUncertainAttempt } from './execution.js';
import { audit, notify, saveState } from './queue.js';
import { base } from './tick.js';

export async function handleFailure(ctx: SchedulerContext,
  state: HumanizePersistedState,
  entry: HumanizeQueueEntry,
  now: Date,
  error: unknown,
): Promise<HumanizeTickResult> {
  const code = error instanceof MomentsError ? error.code : 'INTERNAL_ERROR';
  const message = redactSecrets(error instanceof Error ? error.message : '未知错误').slice(0, 300);
  const newAttempts = Math.min(entry.attempts + 1, ctx.deps.config.policy.humanize.maxPublishAttempts);
  const task = ctx.deps.store.getTask(entry.taskId);
  const uncertain =
    code === 'UNCERTAIN_REQUIRES_MANUAL_CHECK' ||
    task?.state === 'UNCERTAIN' ||
    hasUncertainAttempt(ctx, entry.taskId);
  entry.lastError = `${code}: ${message}`;

  const exhaust = (action: HumanizeAction, reason: string, extra: Partial<HumanizeTickResult> = {}): HumanizeTickResult => {
    entry.attempts = newAttempts;
    entry.exhausted = true;
    entry.lastFailureAt = now.toISOString();
    state.lastError = { at: now.toISOString(), taskId: entry.taskId, code, message };
    state.lastAction = { at: now.toISOString(), action: 'humanize_failed', taskId: entry.taskId, code, reason };
    const current = ctx.deps.store.getTask(entry.taskId);
    if (current !== undefined && !TERMINAL_TASK_STATES.has(current.state) && current.state !== 'PUBLISHED') {
      try {
        ctx.deps.store.updateTaskFields(entry.taskId, {
          errorCode: code,
          errorMessage: `拟人化自动发送失败：${message}`,
        });
      } catch {
        // 忽略：错误字段只是可观测性，不影响安全边界。
      }
    }
    audit(ctx, 'humanize_failed', entry.taskId, reason, {
      code,
      attempts: newAttempts,
      maxAttempts: ctx.deps.config.policy.humanize.maxPublishAttempts,
      uncertain,
      exhausted: true,
    });
    saveState(ctx, state);
    return base(ctx, {
      acted: true,
      action,
      taskId: entry.taskId,
      code,
      reason,
      attempts: newAttempts,
      uncertain,
      ...extra,
    });
  };

  if (uncertain) {
    void notify(ctx,
      `【朋友圈自动发送-需人工核对】任务 ${entry.taskId} 可能已点击发表但无法确认结果。系统不会自动重试，请人工核对后处理 UNCERTAIN。`,
    );
    return exhaust('uncertain', '发表结果不确定，已停止自动重试，等待人工核对', { uncertain: true });
  }

  if (code === 'POLICY_DENIED') {
    // 发布前的时间/策略校验在 tick 之间发生变化：不消耗自动尝试，稍后重新评估。
    entry.scheduledAt = new Date(now.getTime() + 60_000).toISOString();
    audit(ctx, 'humanize_skipped', entry.taskId, `发布策略在到点时拒绝，稍后重新评估：${message}`, {
      code,
      nextScheduledAt: entry.scheduledAt,
    });
    saveState(ctx, state);
    return base(ctx, {
      action: 'blocked',
      taskId: entry.taskId,
      code,
      reason: `发布策略拒绝：${message}`,
      scheduledAt: entry.scheduledAt,
      nextEligibleAt: entry.scheduledAt,
      attempts: entry.attempts,
    });
  }

  const taskIsTerminal = task !== undefined && TERMINAL_TASK_STATES.has(task.state);
  const retryable = (error instanceof MomentsError && error.retryable) || code === 'DESKTOP_UNAVAILABLE' || code === 'DESKTOP_PRECONDITION';
  if (!taskIsTerminal && retryable && newAttempts < ctx.deps.config.policy.humanize.maxPublishAttempts) {
    entry.attempts = newAttempts;
    entry.lastFailureAt = now.toISOString();
    const backoff = retryBackoffSeconds(ctx.deps.config, newAttempts);
    entry.scheduledAt = new Date(now.getTime() + backoff * 1000).toISOString();
    state.lastError = { at: now.toISOString(), taskId: entry.taskId, code, message };
    state.lastAction = {
      at: now.toISOString(),
      action: 'humanize_failed',
      taskId: entry.taskId,
      code,
      reason: `第 ${newAttempts} 次失败，${backoff} 秒后重试`,
    };
    audit(ctx, 'humanize_failed', entry.taskId, `拟人化自动发送第 ${newAttempts} 次失败，${backoff} 秒后重试：${message}`, {
      code,
      attempts: newAttempts,
      maxAttempts: ctx.deps.config.policy.humanize.maxPublishAttempts,
      retryBackoffSeconds: backoff,
      nextScheduledAt: entry.scheduledAt,
      uncertain: false,
    });
    saveState(ctx, state);
    return base(ctx, {
      acted: true,
      action: 'failed',
      taskId: entry.taskId,
      code,
      reason: `第 ${newAttempts} 次失败，${backoff} 秒后重试`,
      attempts: newAttempts,
      scheduledAt: entry.scheduledAt,
      nextEligibleAt: entry.scheduledAt,
    });
  }

  void notify(ctx,
    `【朋友圈自动发送失败】任务 ${entry.taskId} 自动发送失败（${code}），已停止自动尝试，请到本机管理页查看并手动处理。`,
  );
  return exhaust(
    'failed',
    newAttempts >= ctx.deps.config.policy.humanize.maxPublishAttempts
      ? `达到自动尝试上限 ${ctx.deps.config.policy.humanize.maxPublishAttempts} 次，转人工处理`
      : '遇到不可自动重试的错误，转人工处理',
  );
}
