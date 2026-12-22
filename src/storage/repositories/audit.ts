import { newId } from '../../domain/ids.js';
import type { AuditEventRecord } from '../../domain/types.js';
import type { StoreContext } from './connection.js';
import type { AuditFilter } from './records.js';
import { mapAudit } from './rows.js';

export function appendAudit(ctx: StoreContext, event: Omit<AuditEventRecord, 'eventId'>): AuditEventRecord {
  return ctx.tx.run(() => {
    const record: AuditEventRecord = { ...event, eventId: newId('evt') };
    insertAuditInternal(ctx, record);
    return record;
  });
}

export function insertAuditInternal(ctx: StoreContext, event: AuditEventRecord): void {
  ctx.driver
    .prepare(
      `INSERT INTO audit_events (event_id, at, actor, action, task_id, previous_state, next_state, reason, metadata)
         VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)`,
    )
    .run(
      event.eventId,
      event.at,
      event.actor,
      event.action,
      event.taskId,
      event.previousState,
      event.nextState,
      event.reason,
      JSON.stringify(event.metadata),
    );
}

export function listAudit(ctx: StoreContext, filter: AuditFilter = {}): AuditEventRecord[] {
  const limit = Math.min(Math.max(filter.limit ?? 50, 1), 500);
  const conditions: string[] = [];
  const values: unknown[] = [];
  if (filter.taskId !== undefined) {
    conditions.push('task_id = ?');
    values.push(filter.taskId);
  }
  if (filter.action !== undefined) {
    conditions.push('action = ?');
    values.push(filter.action);
  }
  const where = conditions.length === 0 ? '' : `WHERE ${conditions.join(' AND ')}`;
  return ctx.driver
    .prepare(`SELECT * FROM audit_events ${where} ORDER BY at DESC LIMIT ?`)
    .all(...values, limit)
    .map(mapAudit);
}
