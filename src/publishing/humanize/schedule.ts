import { minutesOfDay } from '../../scheduler/time-policy.js';
import { appliedHumanizePolicy, planHumanizeTick } from '../humanize-policy.js';
import { approvedCandidates, contextData, controlState, desktopState } from './candidates.js';
import type { SchedulerContext } from './context.js';
import type { HumanizePersistedState, HumanizeQueueEntry, HumanizeTickResult } from './contracts.js';
import { audit, saveState } from './queue.js';
import { base } from './tick.js';


/**
 * 避免正好卡在整点（HH:00:00）附近发送：命中时往后顺延到整点之后。
 * 只做小范围平移（不超过一分钟），不影响“随机延迟区间”的整体分布。
 */
export function avoidWholeHour(ctx: SchedulerContext, scheduledAt: Date): Date | null {
  const minutes = minutesOfDay(scheduledAt, ctx.deps.config.policy.timeZone);
  const seconds = scheduledAt.getUTCSeconds();
  if (minutes % 60 !== 0 || seconds >= 10) return null;
  const shiftSeconds = 60 - seconds + 5 + Math.floor(ctx.random() * 50);
  return new Date(scheduledAt.getTime() + shiftSeconds * 1000);
}

export async function scheduleNext(ctx: SchedulerContext, state: HumanizePersistedState, now: Date): Promise<HumanizeTickResult> {
  const candidates = approvedCandidates(ctx, state);
  if (candidates.length === 0) {
    return base(ctx, { action: 'idle', code: 'NO_CANDIDATE', reason: '没有等待自动发送的已批准任务' });
  }
  const desktop = await desktopState(ctx);
  const plan = planHumanizeTick({
    now,
    config: ctx.deps.config,
    env: ctx.env,
    control: controlState(ctx),
    desktop,
    candidates,
    ...contextData(ctx, now),
    random: ctx.random,
  });
  if (!plan.allowed || plan.taskId === null || plan.nextEligibleAt === null) {
    const blockedTaskId = plan.skipped[0]?.taskId ?? null;
    // 只在阻塞原因发生变化时写审计，避免调度器每 10 秒刷一条 skip。
    if (state.lastAction?.code !== plan.code || state.lastAction?.taskId !== blockedTaskId) {
      state.lastAction = {
        at: now.toISOString(),
        action: 'humanize_skipped',
        taskId: blockedTaskId,
        code: plan.code,
        reason: plan.reason,
      };
      audit(ctx, 'humanize_skipped', blockedTaskId, `当前不自动发送：${plan.reason}`, {
        code: plan.code,
        nextEligibleAt: plan.nextEligibleAt,
        candidateCodes: plan.skipped.map((item) => item.code),
      });
      saveState(ctx, state);
    }
    return base(ctx, {
      action: 'blocked',
      taskId: blockedTaskId,
      code: plan.code,
      reason: plan.reason,
      nextEligibleAt: plan.nextEligibleAt,
      attempts: 0,
    });
  }
  const candidate = candidates.find((item) => item.taskId === plan.taskId);
  if (candidate === undefined) {
    return base(ctx, { action: 'idle', code: 'NO_CANDIDATE', reason: '候选任务在排期时消失' });
  }
  const entry: HumanizeQueueEntry = {
    taskId: candidate.taskId,
    approvalId: candidate.approvalId,
    contentHash: candidate.contentHash,
    scheduledAt: plan.nextEligibleAt,
    delaySeconds: plan.delaySeconds,
    createdAt: now.toISOString(),
    attempts: 0,
    exhausted: false,
    lastError: null,
    lastFailureAt: null,
  };
  const scheduledDate = new Date(plan.nextEligibleAt);
  const shifted = avoidWholeHour(ctx, scheduledDate);
  if (shifted !== null) {
    entry.scheduledAt = shifted.toISOString();
    entry.delaySeconds = Math.max(1, Math.round((shifted.getTime() - now.getTime()) / 1000));
  }
  state.entries.push(entry);
  state.lastAction = {
    at: now.toISOString(),
    action: 'humanize_scheduled',
    taskId: entry.taskId,
    code: 'OK',
    reason: `计划 ${entry.delaySeconds} 秒后自动发送`,
  };
  audit(ctx, 'humanize_scheduled', entry.taskId, `已排期拟人化自动发送（延迟 ${entry.delaySeconds} 秒）`, {
    scheduledAt: entry.scheduledAt,
    delaySeconds: entry.delaySeconds,
    appliedPolicy: appliedHumanizePolicy(ctx.deps.config, ctx.env),
  });
  saveState(ctx, state);
  return base(ctx, {
    acted: true,
    action: 'scheduled',
    taskId: entry.taskId,
    code: 'OK',
    reason: `已排期拟人化自动发送（延迟 ${entry.delaySeconds} 秒）`,
    delaySeconds: entry.delaySeconds,
    scheduledAt: entry.scheduledAt,
    nextEligibleAt: entry.scheduledAt,
  });
}
