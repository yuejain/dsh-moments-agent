import type { TaskRecord } from '../../domain/types.js';
import type { StoreContext } from './connection.js';
import { mapApproval, mapAttempt, mapDraft, mapIdea, num, str } from './rows.js';

type Row = Record<string, unknown>;

function group<T>(rows: Row[], map: (row: Row) => T) {
  const byTask = new Map<string, T[]>();
  for (const row of rows) {
    const id = str(row, 'task_id');
    const list = byTask.get(id);
    if (list) list.push(map(row));
    else byTask.set(id, [map(row)]);
  }
  return byTask;
}

// The selected page is capped at 500 tasks. Keep the one-to-many relations separate
// to avoid multiplying approvals, attempts and assets in a single joined result.
export function readTaskSummaries(ctx: StoreContext, tasks: readonly TaskRecord[]) {
  if (!tasks.length) return [];
  const ids = tasks.map(t => t.taskId);
  const keys = '(' + ids.map(() => '?').join(',') + ')';
  const rows = (sql: string) => ctx.driver.prepare(sql).all(...ids);
  const ideas = group(rows('SELECT * FROM ideas WHERE task_id IN ' + keys), mapIdea);
  const drafts = group(rows('SELECT * FROM drafts WHERE is_current = 1 AND task_id IN ' + keys), mapDraft);
  const approvals = group(rows('SELECT * FROM approvals WHERE task_id IN ' + keys +
    ' ORDER BY task_id, created_at DESC'), mapApproval);
  const attempts = group(rows('SELECT * FROM publish_attempts WHERE task_id IN ' + keys +
    ' ORDER BY task_id, created_at'), mapAttempt);
  const assets = group(rows(`SELECT t.task_id, a.asset_id, a.sha256, a.mime, a.width, a.height, a.source, a.license
    FROM task_assets t JOIN media_assets a ON t.asset_id = a.asset_id
    WHERE t.task_id IN ${keys} ORDER BY t.task_id, t.position`), row => ({
    assetId: str(row, 'asset_id'), sha256: str(row, 'sha256'), mime: str(row, 'mime'),
    width: num(row, 'width'), height: num(row, 'height'), source: str(row, 'source'), license: str(row, 'license'),
  }));

  return tasks.map(task => {
    const id = task.taskId;
    const reviews = approvals.get(id) ?? [];
    const history = attempts.get(id) ?? [];
    return {
      task, idea: ideas.get(id)?.[0] ?? null, draft: drafts.get(id)?.[0] ?? null, assets: assets.get(id) ?? [],
      approval: reviews[0] ?? null, approvals: reviews, attempts: history, attempt: history.at(-1) ?? null,
    };
  });
}
