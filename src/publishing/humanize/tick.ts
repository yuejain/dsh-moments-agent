import { effectivePublishMode } from '../publish-policy.js';
import type { SchedulerContext } from './context.js';
import type { HumanizeTickResult } from './contracts.js';
import { executeEntry } from './execution.js';
import { loadState, prune, saveState } from './queue.js';
import { scheduleNext } from './schedule.js';

export function base(ctx: SchedulerContext, overrides: Partial<HumanizeTickResult> = {}): HumanizeTickResult {
  return {
    acted: false,
    action: 'idle',
    taskId: null,
    code: 'OK',
    reason: '',
    delaySeconds: 0,
    scheduledAt: null,
    nextEligibleAt: null,
    attempts: 0,
    maxAttempts: ctx.deps.config.policy.humanize.maxPublishAttempts,
    uncertain: false,
    ...overrides,
  };
}

export function remember(ctx: SchedulerContext, result: HumanizeTickResult): HumanizeTickResult {
  ctx.lastTick = result;
  return result;
}

export async function tick(ctx: SchedulerContext): Promise<HumanizeTickResult> {
  const now = ctx.clock();
  const humanize = ctx.deps.config.policy.humanize;
  if (!humanize.enabled) {
    return remember(ctx,
      base(ctx, { action: 'disabled', code: 'HUMANIZE_DISABLED', reason: '拟人化自动发送未开启（policy.humanize.enabled=false）' }),
    );
  }
  if (ctx.deps.control.killSwitch || ctx.deps.config.killSwitch) {
    return remember(ctx, base(ctx, { action: 'blocked', code: 'KILL_SWITCH_ACTIVE', reason: '全局 Kill Switch 已启用' }));
  }
  if (ctx.deps.control.paused) {
    return remember(ctx, base(ctx, { action: 'blocked', code: 'PAUSED', reason: '系统已暂停' }));
  }
  if (effectivePublishMode(ctx.deps.config, ctx.env) === 'PREPARE_ONLY') {
    return remember(ctx,
      base(ctx, { action: 'blocked', code: 'PUBLISH_MODE_DISABLED', reason: '发布模式为 PREPARE_ONLY，禁止自动发表' }),
    );
  }
  if (ctx.running) {
    return remember(ctx, base(ctx, { action: 'busy', code: 'HUMANIZE_BUSY', reason: '上一次拟人化 tick 尚未结束' }));
  }
  ctx.running = true;
  try {
    let state = loadState(ctx);
    const pruned = prune(ctx, state);
    state = pruned.state;
    if (pruned.changed) saveState(ctx, state);

    const due = state.entries
      .filter((entry) => !entry.exhausted && Date.parse(entry.scheduledAt) <= now.getTime())
      .sort((left, right) => left.scheduledAt.localeCompare(right.scheduledAt))[0];
    if (due !== undefined) return remember(ctx, await executeEntry(ctx, state, due, now));

    const pending = state.entries.filter((entry) => !entry.exhausted).sort((left, right) => left.scheduledAt.localeCompare(right.scheduledAt))[0];
    if (pending !== undefined) {
      return remember(ctx,
        base(ctx, {
          action: 'waiting',
          taskId: pending.taskId,
          code: 'WAITING',
          reason: '已排期，等待拟人化延迟',
          scheduledAt: pending.scheduledAt,
          nextEligibleAt: pending.scheduledAt,
          attempts: pending.attempts,
          delaySeconds: pending.delaySeconds,
        }),
      );
    }
    return remember(ctx, await scheduleNext(ctx, state, now));
  } finally {
    ctx.running = false;
  }
}
