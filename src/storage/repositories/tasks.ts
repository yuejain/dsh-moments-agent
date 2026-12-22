import { newId } from '../../domain/ids.js';
import { MomentsError } from '../../domain/result.js';
import { assertTransition } from '../../domain/state-machine.js';
import type { MomentState, TaskRecord, Visibility } from '../../domain/types.js';
import { insertAuditInternal } from './audit.js';
import { TASK_PATCH_FIELDS } from './columns.js';
import type { StoreContext } from './connection.js';
import type { TaskPatch, TransitionInput, TransitionResult } from './records.js';
import { mapTask, num, str } from './rows.js';

export function storeTimestamp(ctx: StoreContext): string {
  return ctx.now().toISOString();
}

export function createTask(ctx: StoreContext, taskId: string, visibility: Visibility = 'PUBLIC'): TaskRecord {
  const at = storeTimestamp(ctx);
  ctx.driver
    .prepare(
      `INSERT INTO moment_tasks (task_id, state, visibility, created_at, updated_at)
         VALUES (?, 'IDEA_CREATED', ?, ?, ?)`,
    )
    .run(taskId, visibility, at, at);
  return ctx.api.requireTask(taskId);
}

export function requireTask(ctx: StoreContext, taskId: string): TaskRecord {
  const task = ctx.api.getTask(taskId);
  if (task === undefined) {
    throw new MomentsError('NOT_FOUND', `任务不存在：${taskId}`, { details: { taskId } });
  }
  return task;
}

export function listTasks(ctx: StoreContext, states?: readonly MomentState[], limit = 50): TaskRecord[] {
  const capped = Math.min(Math.max(limit, 1), 500);
  if (states === undefined || states.length === 0) {
    return ctx.driver
      .prepare('SELECT * FROM moment_tasks ORDER BY updated_at DESC LIMIT ?')
      .all(capped)
      .map(mapTask);
  }
  const placeholders = states.map(() => '?').join(',');
  return ctx.driver
    .prepare(`SELECT * FROM moment_tasks WHERE state IN (${placeholders}) ORDER BY updated_at DESC LIMIT ?`)
    .all(...states, capped)
    .map(mapTask);
}

export function countTasksByState(ctx: StoreContext): Record<string, number> {
  const rows = ctx.driver.prepare('SELECT state, COUNT(*) AS n FROM moment_tasks GROUP BY state').all();
  const counts: Record<string, number> = {};
  for (const row of rows) counts[str(row, 'state')] = num(row, 'n');
  return counts;
}

/**
   * 唯一合法的状态迁移入口：读取当前状态 -> 校验 -> 写状态/字段 -> 写审计事件。
   * 使用事务 + 乐观并发保护（WHERE state = ?）避免并发重复迁移。
   */
export function transitionTask(ctx: StoreContext, taskId: string, input: TransitionInput): TransitionResult {
  return ctx.tx.run(() => {
    const current = ctx.api.requireTask(taskId);
    assertTransition(current.state, input.nextState);
    const at = storeTimestamp(ctx);
    const patch = input.patch ?? {};
    const assignments: string[] = ['state = ?', 'updated_at = ?'];
    const values: unknown[] = [input.nextState, at];
    for (const [key, column] of Object.entries(TASK_PATCH_FIELDS)) {
      const value = patch[key as keyof TaskPatch];
      if (value === undefined) continue;
      assignments.push(`${column} = ?`);
      values.push(value);
    }
    const changes = ctx.driver
      .prepare(`UPDATE moment_tasks SET ${assignments.join(', ')} WHERE task_id = ? AND state = ?`)
      .run(...values, taskId, current.state).changes;
    if (changes !== 1) {
      throw new MomentsError('CONFLICT', '任务状态已被其他操作修改，请重新读取后重试', {
        retryable: false,
        details: { taskId, expectedState: current.state },
      });
    }
    insertAuditInternal(ctx, {
      eventId: newId('evt'),
      at,
      actor: input.actor,
      action: 'state_transition',
      taskId,
      previousState: current.state,
      nextState: input.nextState,
      reason: input.reason,
      metadata: input.metadata ?? {},
    });
    return { task: ctx.api.requireTask(taskId), previousState: current.state };
  });
}

/** 仅更新非状态字段；不得用于状态迁移。 */
export function updateTaskFields(ctx: StoreContext, taskId: string, patch: TaskPatch): TaskRecord {
  const assignments: string[] = ['updated_at = ?'];
  const values: unknown[] = [storeTimestamp(ctx)];
  for (const [key, column] of Object.entries(TASK_PATCH_FIELDS)) {
    const value = patch[key as keyof TaskPatch];
    if (value === undefined) continue;
    assignments.push(`${column} = ?`);
    values.push(value);
  }
  ctx.driver.prepare(`UPDATE moment_tasks SET ${assignments.join(', ')} WHERE task_id = ?`).run(...values, taskId);
  return ctx.api.requireTask(taskId);
}

export function assertState(ctx: StoreContext, taskId: string, expected: readonly MomentState[]): TaskRecord {
  const task = ctx.api.requireTask(taskId);
  if (!expected.includes(task.state)) {
    throw new MomentsError('CONFLICT', `任务 ${taskId} 当前状态为 ${task.state}，期望 ${expected.join('/')}`, {
      details: { taskId, state: task.state, expected },
    });
  }
  return task;
}
