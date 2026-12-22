import { redactSecrets } from '../../security/redaction.js';
import type { SchedulerContext } from './context.js';
import {
  HUMANIZE_STATE_SETTING,
  type HumanizeLastAction,
  type HumanizeLastError,
  type HumanizePersistedState,
  type HumanizeQueueEntry,
  defaultState,
} from './contracts.js';

export function loadState(ctx: SchedulerContext): HumanizePersistedState {
  try {
    const raw = ctx.deps.store.getSetting(HUMANIZE_STATE_SETTING);
    if (raw === undefined || raw.trim() === '') return defaultState();
    const parsed = JSON.parse(raw) as Partial<HumanizePersistedState>;
    if (parsed === null || typeof parsed !== 'object' || !Array.isArray(parsed.entries)) return defaultState();
    return {
      version: 1,
      entries: parsed.entries
        .filter((entry): entry is HumanizeQueueEntry => {
          return (
            entry !== null &&
            typeof entry === 'object' &&
            typeof (entry as HumanizeQueueEntry).taskId === 'string' &&
            typeof (entry as HumanizeQueueEntry).scheduledAt === 'string'
          );
        })
        .map((entry) => ({
          ...entry,
          lastFailureAt: typeof entry.lastFailureAt === 'string' ? entry.lastFailureAt : null,
        })),
      lastError:
        parsed.lastError !== null && typeof parsed.lastError === 'object'
          ? (parsed.lastError as HumanizeLastError)
          : null,
      lastAction:
        parsed.lastAction !== null && typeof parsed.lastAction === 'object'
          ? (parsed.lastAction as HumanizeLastAction)
          : null,
    };
  } catch (error) {
    ctx.deps.logger.warn('拟人化状态读取失败，使用空状态', {
      error: error instanceof Error ? error.message : 'unknown',
    });
    return defaultState();
  }
}

export function saveState(ctx: SchedulerContext, state: HumanizePersistedState): void {
  try {
    ctx.deps.store.setSetting(HUMANIZE_STATE_SETTING, JSON.stringify(state));
  } catch (error) {
    ctx.deps.logger.warn('拟人化状态写入失败', {
      error: error instanceof Error ? error.message : 'unknown',
    });
  }
}

export function audit(ctx: SchedulerContext, action: string, taskId: string | null, reason: string, metadata: Record<string, unknown>): void {
  try {
    ctx.deps.store.appendAudit({
      at: ctx.clock().toISOString(),
      actor: 'scheduler',
      action,
      taskId,
      previousState: null,
      nextState: null,
      reason: redactSecrets(reason).slice(0, 500),
      metadata,
    });
  } catch (error) {
    ctx.deps.logger.warn('拟人化审计写入失败', {
      error: error instanceof Error ? error.message : 'unknown',
    });
  }
}

export async function notify(ctx: SchedulerContext, text: string): Promise<void> {
  try {
    await ctx.deps.ownerChannel.sendText(text);
  } catch (error) {
    ctx.deps.logger.warn('拟人化通知发送失败', {
      error: redactSecrets(error instanceof Error ? error.message : 'unknown'),
    });
  }
}

export function prune(ctx: SchedulerContext, state: HumanizePersistedState): { state: HumanizePersistedState; changed: boolean; } {
  let changed = false;
  const kept: HumanizeQueueEntry[] = [];
  for (const entry of state.entries) {
    const task = ctx.deps.store.getTask(entry.taskId);
    if (task === undefined) {
      changed = true;
      audit(ctx, 'humanize_skipped', entry.taskId, '任务已不存在，取消拟人化排期', { code: 'TASK_MISSING' });
      continue;
    }
    if (!(ctx.deps.config.publishMode === 'POLICY_AUTONOMOUS' ? ['READY_TO_PUBLISH', 'READY_FOR_APPROVAL', 'APPROVED', 'QUEUED'] : ['APPROVED', 'QUEUED']).includes(task.state)) {
      changed = true;
      audit(ctx, 'humanize_skipped', entry.taskId, `任务状态变为 ${task.state}，取消拟人化排期`, {
        code: `TASK_${task.state}`,
      });
      if (task.state === 'UNCERTAIN' && !entry.exhausted) {
        void notify(ctx,
          `【朋友圈自动发送-需人工核对】任务 ${entry.taskId} 进入 UNCERTAIN。系统不会自动重试，请人工核对朋友圈。`,
        );
      }
      continue;
    }
    if (!entry.exhausted && (task.approvalId !== entry.approvalId || task.contentHash !== entry.contentHash)) {
      changed = true;
      audit(ctx, 'humanize_skipped', entry.taskId, '审批或内容哈希已变化，取消旧排期', {
        code: 'CONTENT_CHANGED',
      });
      continue;
    }
    if (entry.exhausted && task.state === 'APPROVED' && task.approvalId !== entry.approvalId) {
      // 所有者重新审批了新内容：允许新内容重新排期，旧失败记录不再阻塞。
      changed = true;
      audit(ctx, 'humanize_skipped', entry.taskId, '已获得新的审批，清理旧的失败排期', { code: 'RETRY_RESET' });
      continue;
    }
    kept.push(entry);
  }
  state.entries = kept;
  return { state, changed };
}

export function removeEntry(state: HumanizePersistedState, taskId: string): void {
  state.entries = state.entries.filter((entry) => entry.taskId !== taskId);
}
