import { MomentsError } from '../../domain/result.js';
import type {
  PublishAttemptRecord,
  PublishAttemptState,
  PublishedPostRecord,
  PublishVerification,
} from '../../domain/types.js';
import type { StoreContext } from './connection.js';
import type { CreateAttemptInput } from './records.js';
import { mapAttempt, mapPublished, num } from './rows.js';
import { storeTimestamp } from './tasks.js';

export function createAttempt(ctx: StoreContext, input: CreateAttemptInput): { attempt: PublishAttemptRecord; created: boolean; } {
  return ctx.tx.run(() => {
    const existing = ctx.api.findAttemptByIdempotencyKey(input.idempotencyKey);
    if (existing !== undefined) return { attempt: existing, created: false };
    const at = input.now.toISOString();
    ctx.driver
      .prepare(
        `INSERT INTO publish_attempts (attempt_id, task_id, approval_id, idempotency_key, content_hash,
            asset_manifest_hash, account_id, state, mode, created_at, updated_at)
           VALUES (?, ?, ?, ?, ?, ?, ?, 'PLANNED', ?, ?, ?)`,
      )
      .run(
        input.attemptId,
        input.taskId,
        input.approvalId,
        input.idempotencyKey,
        input.contentHash,
        input.assetManifestHash,
        input.accountId,
        input.mode,
        at,
        at,
      );
    return { attempt: ctx.api.requireAttempt(input.attemptId), created: true };
  });
}

export function getAttempt(ctx: StoreContext, attemptId: string): PublishAttemptRecord | undefined {
  const row = ctx.driver.prepare('SELECT * FROM publish_attempts WHERE attempt_id = ?').get(attemptId);
  return row === undefined ? undefined : mapAttempt(row);
}

export function requireAttempt(ctx: StoreContext, attemptId: string): PublishAttemptRecord {
  const attempt = ctx.api.getAttempt(attemptId);
  if (attempt === undefined) throw new MomentsError('NOT_FOUND', `发布尝试不存在：${attemptId}`);
  return attempt;
}

export function findAttemptByIdempotencyKey(ctx: StoreContext, idempotencyKey: string): PublishAttemptRecord | undefined {
  const row = ctx.driver.prepare('SELECT * FROM publish_attempts WHERE idempotency_key = ?').get(idempotencyKey);
  return row === undefined ? undefined : mapAttempt(row);
}

export function updateAttempt(ctx: StoreContext,
  attemptId: string,
  patch: {
    state?: PublishAttemptState;
    screenshotPath?: string | null;
    verification?: PublishVerification | null;
    errorCode?: string | null;
  },
): PublishAttemptRecord {
  const assignments: string[] = ['updated_at = ?'];
  const values: unknown[] = [storeTimestamp(ctx)];
  if (patch.state !== undefined) {
    assignments.push('state = ?');
    values.push(patch.state);
  }
  if (patch.screenshotPath !== undefined) {
    assignments.push('screenshot_path = ?');
    values.push(patch.screenshotPath);
  }
  if (patch.verification !== undefined) {
    assignments.push('verification = ?');
    values.push(patch.verification === null ? null : JSON.stringify(patch.verification));
  }
  if (patch.errorCode !== undefined) {
    assignments.push('error_code = ?');
    values.push(patch.errorCode);
  }
  ctx.driver.prepare(`UPDATE publish_attempts SET ${assignments.join(', ')} WHERE attempt_id = ?`).run(...values, attemptId);
  return ctx.api.requireAttempt(attemptId);
}

export function insertPublished(ctx: StoreContext, post: PublishedPostRecord): void {
  ctx.driver
    .prepare(
      `INSERT INTO published_posts (post_id, task_id, attempt_id, text, visibility, account_id,
          content_hash, published_at, verified) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)`,
    )
    .run(
      post.postId,
      post.taskId,
      post.attemptId,
      post.text,
      post.visibility,
      post.accountId,
      post.contentHash,
      post.publishedAt,
      post.verified ? 1 : 0,
    );
}

export function getPublishedByAttempt(ctx: StoreContext, attemptId: string): PublishedPostRecord | undefined {
  const row = ctx.driver.prepare('SELECT * FROM published_posts WHERE attempt_id = ?').get(attemptId);
  return row === undefined ? undefined : mapPublished(row);
}

export function getPublishedByContentHash(ctx: StoreContext, contentHash: string): PublishedPostRecord | undefined {
  const row = ctx.driver.prepare('SELECT * FROM published_posts WHERE content_hash = ?').get(contentHash);
  return row === undefined ? undefined : mapPublished(row);
}

export function listPublished(ctx: StoreContext, limit = 20): PublishedPostRecord[] {
  return ctx.driver
    .prepare('SELECT * FROM published_posts ORDER BY published_at DESC LIMIT ?')
    .all(Math.min(Math.max(limit, 1), 200))
    .map(mapPublished);
}

export function countPublishedSince(ctx: StoreContext, isoThreshold: string): number {
  const row = ctx.driver
    .prepare('SELECT COUNT(*) AS n FROM published_posts WHERE published_at >= ?')
    .get(isoThreshold);
  return row === undefined ? 0 : num(row, 'n');
}
