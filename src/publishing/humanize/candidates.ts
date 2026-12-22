import { todayThreshold } from '../../brain/decision-engine.js';
import type { PublishAttemptState, TaskRecord } from '../../domain/types.js';
import type { HumanizeCandidate, HumanizeControlState, HumanizeDesktopState } from '../humanize-policy.js';
import type { SchedulerContext } from './context.js';
import type { HumanizePersistedState } from './contracts.js';

export function controlState(ctx: SchedulerContext): HumanizeControlState {
  return { killSwitch: ctx.deps.control.killSwitch || ctx.deps.config.killSwitch, paused: ctx.deps.control.paused };
}

export function buildCandidate(ctx: SchedulerContext, task: TaskRecord, attempts: number, lastFailureAt: string | null = null): HumanizeCandidate {
  const approvals = ctx.deps.store.listApprovalsForTask(task.taskId);
  const approval =
    (task.approvalId === null ? undefined : approvals.find((item) => item.approvalId === task.approvalId)) ??
    approvals.find((item) => item.status === 'approved') ??
    null;
  let text = '';
  try {
    text = ctx.deps.store.requireCurrentDraft(task.taskId).text;
  } catch {
    text = '';
  }
  const attemptsList = ctx.deps.store.listAttemptsForTask(task.taskId);
  const lastAttempt = attemptsList.length === 0 ? null : (attemptsList[attemptsList.length - 1] as (typeof attemptsList)[number]);
  return {
    taskId: task.taskId,
    state: task.state,
    contentHash: task.contentHash ?? '',
    accountId: task.accountId ?? '',
    approvalId: approval?.approvalId ?? null,
    approvalStatus: approval?.status ?? null,
    approvalExpiresAt: approval?.expiresAt ?? null,
    approvalContentHash: approval?.contentHash ?? null,
    text,
    attempts,
    // 失败时间优先用调度器自己的运行时时钟（可测试/可重启），
    // 避免宿主真实时间与注入时钟不一致导致退避计算漂移。
    lastAttemptAt: lastFailureAt ?? lastAttempt?.updatedAt ?? null,
    lastAttemptState: (lastAttempt?.state ?? null) as PublishAttemptState | null,
  };
}

export function approvedCandidates(ctx: SchedulerContext, state: HumanizePersistedState): HumanizeCandidate[] {
  const exhausted = new Set(state.entries.filter((entry) => entry.exhausted).map((entry) => entry.taskId));
  return ctx.deps.store
    .listTasks(ctx.deps.config.publishMode === 'POLICY_AUTONOMOUS' ? ['READY_TO_PUBLISH', 'READY_FOR_APPROVAL', 'APPROVED'] : ['APPROVED'], 20)
    .filter((task) => Boolean(task.accountId) && !exhausted.has(task.taskId))
    .sort((left, right) => left.createdAt.localeCompare(right.createdAt))
    .map((task) => buildCandidate(ctx, task, 0));
}

export function contextData(ctx: SchedulerContext, now: Date): {
  lastPublishedAt: string | null;
  todayCount: number;
  recentTexts: readonly string[];
  publishedContentHashes: readonly string[];
} {
  return {
    lastPublishedAt: ctx.deps.store.latestPublishedAt(),
    todayCount: ctx.deps.store.countPublishedSince(todayThreshold(now, ctx.deps.config.policy.timeZone)),
    recentTexts: ctx.deps.store.recentPublishedTexts(20).map((item) => item.text),
    publishedContentHashes: ctx.deps.store.listPublished(200).map((post) => post.contentHash),
  };
}

export async function desktopState(ctx: SchedulerContext): Promise<HumanizeDesktopState | null> {
  if (!ctx.deps.config.desktopExecutor.enabled) return null;
  try {
    const health = await ctx.deps.desktop.health();
    let status = null;
    try {
      status = await ctx.deps.desktop.status();
    } catch {
      status = null;
    }
    return {
      ok: health.ok,
      allowPublish: health.allowPublish,
      wechatInstalled: health.wechatInstalled,
      wechatReady:
        status !== null &&
        status.running &&
        status.loggedIn &&
        status.accountId !== null &&
        status.supported &&
        status.interactive &&
        !status.locked,
      accountId: status?.accountId ?? null,
    };
  } catch (error) {
    ctx.deps.logger.debug('拟人化读取执行器状态失败', {
      error: error instanceof Error ? error.message : 'unknown',
    });
    return null;
  }
}
