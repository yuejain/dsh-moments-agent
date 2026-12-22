import { newId } from '../../domain/ids.js';
import type { PersonaMemoryRecord, UserPreferenceRecord } from '../../domain/types.js';
import type { StoreContext } from './connection.js';
import { str } from './rows.js';
import { storeTimestamp } from './tasks.js';

export function getSetting(ctx: StoreContext, key: string): string | undefined {
  const row = ctx.driver.prepare('SELECT value FROM system_settings WHERE key = ?').get(key);
  return row === undefined ? undefined : str(row, 'value');
}

/** 先持久化领取，再执行命令；崩溃后不重放。失败由所有者重新发送新消息。 */
export function claimOwnerCommand(ctx: StoreContext, key: string): boolean {
  return ctx.driver.prepare(
    'INSERT OR IGNORE INTO owner_command_receipts(command_key, claimed_at) VALUES (?, ?)',
  ).run(key, storeTimestamp(ctx)).changes === 1;
}

export function setSetting(ctx: StoreContext, key: string, value: string): void {
  ctx.driver
    .prepare(
      `INSERT INTO system_settings (key, value, updated_at) VALUES (?, ?, ?)
         ON CONFLICT(key) DO UPDATE SET value = excluded.value, updated_at = excluded.updated_at`,
    )
    .run(key, value, storeTimestamp(ctx));
}

export function getPreference(ctx: StoreContext, key: string): UserPreferenceRecord | undefined {
  const row = ctx.driver.prepare('SELECT * FROM user_preferences WHERE key = ?').get(key);
  return row === undefined
    ? undefined
    : { key: str(row, 'key'), value: str(row, 'value'), updatedAt: str(row, 'updated_at') };
}

export function setPreference(ctx: StoreContext, key: string, value: string): void {
  ctx.driver
    .prepare(
      `INSERT INTO user_preferences (key, value, updated_at) VALUES (?, ?, ?)
         ON CONFLICT(key) DO UPDATE SET value = excluded.value, updated_at = excluded.updated_at`,
    )
    .run(key, value, storeTimestamp(ctx));
}

export function upsertMemory(ctx: StoreContext, kind: PersonaMemoryRecord['kind'], key: string, value: string): PersonaMemoryRecord {
  const at = storeTimestamp(ctx);
  ctx.driver
    .prepare(
      `INSERT INTO persona_memories (memory_id, kind, key, value, created_at, updated_at)
         VALUES (?, ?, ?, ?, ?, ?)
         ON CONFLICT(kind, key) DO UPDATE SET value = excluded.value, updated_at = excluded.updated_at`,
    )
    .run(newId('mem'), kind, key, value, at, at);
  const row = ctx.driver.prepare('SELECT * FROM persona_memories WHERE kind = ? AND key = ?').get(kind, key);
  return {
    memoryId: str(row ?? {}, 'memory_id'),
    kind,
    key,
    value,
    createdAt: str(row ?? {}, 'created_at'),
    updatedAt: str(row ?? {}, 'updated_at'),
  };
}

export function listMemories(ctx: StoreContext, kind?: PersonaMemoryRecord['kind'], limit = 50): PersonaMemoryRecord[] {
  const rows =
    kind === undefined
      ? ctx.driver.prepare('SELECT * FROM persona_memories ORDER BY updated_at DESC LIMIT ?').all(limit)
      : ctx.driver
        .prepare('SELECT * FROM persona_memories WHERE kind = ? ORDER BY updated_at DESC LIMIT ?')
        .all(kind, limit);
  return rows.map((row) => ({
    memoryId: str(row, 'memory_id'),
    kind: str(row, 'kind') as PersonaMemoryRecord['kind'],
    key: str(row, 'key'),
    value: str(row, 'value'),
    createdAt: str(row, 'created_at'),
    updatedAt: str(row, 'updated_at'),
  }));
}
