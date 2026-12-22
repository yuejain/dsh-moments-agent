import { todayThreshold } from '../../brain/decision-engine.js';
import { isQuietHours, minutesOfDay } from '../../scheduler/time-policy.js';
import { isWithinActiveHours, nextTimeEligibleAt } from '../humanize-policy.js';
import { effectivePublishMode } from '../publish-policy.js';
import type { SchedulerContext } from './context.js';
import type { HumanizeQueueView, HumanizeStatus } from './contracts.js';
import { loadState } from './queue.js';

export function status(ctx: SchedulerContext): HumanizeStatus {
  const now = ctx.clock();
  const config = ctx.deps.config;
  const humanize = config.policy.humanize;
  const timeZone = config.policy.timeZone;
  const state = loadState(ctx);
  const effective = effectivePublishMode(config, ctx.env);
  const lastPublishedAt = ctx.deps.store.latestPublishedAt();
  const todayCount = ctx.deps.store.countPublishedSince(todayThreshold(now, timeZone));
  const blockedReasons: string[] = [];
  if (!humanize.enabled) blockedReasons.push('HUMANIZE_DISABLED');
  if (effective === 'PREPARE_ONLY') blockedReasons.push('PUBLISH_MODE_DISABLED');
  if (ctx.deps.control.killSwitch || config.killSwitch) blockedReasons.push('KILL_SWITCH_ACTIVE');
  if (ctx.deps.control.paused) blockedReasons.push('PAUSED');

  const queue = state.entries
    .slice()
    .sort((left, right) => left.scheduledAt.localeCompare(right.scheduledAt))
    .map<HumanizeQueueView>((entry) => ({
      taskId: entry.taskId,
      approvalId: entry.approvalId,
      scheduledAt: entry.scheduledAt,
      delaySeconds: entry.delaySeconds,
      attempts: entry.attempts,
      exhausted: entry.exhausted,
      lastError: entry.lastError,
    }));
  const pending = queue.filter((entry) => !entry.exhausted);
  const nextScheduledAt = pending[0]?.scheduledAt ?? null;
  const timeEligible = nextTimeEligibleAt(now, config, lastPublishedAt, todayCount);
  let nextEligibleAt: string | null = null;
  if (blockedReasons.length === 0) {
    const candidateTimes = [timeEligible.getTime(), nextScheduledAt === null ? 0 : Date.parse(nextScheduledAt)];
    nextEligibleAt = new Date(Math.max(...candidateTimes)).toISOString();
  }
  const localNow = now.toISOString();
  const minutes = minutesOfDay(now, timeZone);
  const localTime = `${String(Math.floor(minutes / 60)).padStart(2, '0')}:${String(minutes % 60).padStart(2, '0')}`;
  return {
    enabled: humanize.enabled,
    active: blockedReasons.length === 0,
    publishMode: config.publishMode,
    effectivePublishMode: effective,
    config: {
      delaySeconds: humanize.delaySeconds,
      activeHours: humanize.activeHours,
      minIntervalSeconds: humanize.minIntervalSeconds,
      effectiveIntervalSeconds: Math.max(humanize.minIntervalSeconds, config.policy.minIntervalMinutes * 60),
      jitterSeconds: humanize.jitterSeconds,
      maxPublishAttempts: humanize.maxPublishAttempts,
      backoffSeconds: humanize.backoffSeconds,
      dailyLimit: config.policy.dailyLimit,
      timeZone,
      quietHours: config.policy.quietHours,
    },
    time: {
      now: localNow,
      localTime,
      inActiveHours: inActiveHours(ctx, now),
      inQuietHours: inQuietHours(ctx, now),
    },
    today: {
      published: todayCount,
      limit: config.policy.dailyLimit,
      remaining: Math.max(0, config.policy.dailyLimit - todayCount),
    },
    lastPublishedAt,
    nextEligibleAt,
    nextScheduledAt,
    queue,
    lastError: state.lastError,
    lastAction: state.lastAction,
    blockedReasons,
    lastTick: ctx.lastTick,
  };
}

export function inActiveHours(ctx: SchedulerContext, now: Date): boolean {
  // 直接复用策略模块的时间窗口判断，避免两份实现漂移。
  return isWithinActiveHours(now, ctx.deps.config);
}

export function inQuietHours(ctx: SchedulerContext, now: Date): boolean {
  return isQuietHours(now, ctx.deps.config.policy.quietHours, ctx.deps.config.policy.timeZone);
}
