import { MomentsError } from '../../domain/result.js';
import type {
  ImageReviewRecord,
  ImageReviewReport,
  ImageTaskRecord,
  MediaAssetRecord,
  RiskFlag,
} from '../../domain/types.js';
import type { StoreContext } from './connection.js';
import { mapAsset, mapImageTask, mapReview } from './rows.js';
import { storeTimestamp } from './tasks.js';

export function insertImageTask(ctx: StoreContext, task: ImageTaskRecord): void {
  ctx.driver
    .prepare(
      `INSERT INTO image_tasks (image_task_id, draft_id, task_id, prompt, negative_prompt, aspect_ratio,
          resolution, style_profile, provider, status, requires_user_action, attempts, last_error,
          created_at, updated_at, expires_at)
         VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
    )
    .run(
      task.imageTaskId,
      task.draftId,
      task.taskId,
      task.prompt,
      task.negativePrompt,
      task.aspectRatio,
      task.resolution,
      task.styleProfile,
      task.provider,
      task.status,
      task.requiresUserAction ? 1 : 0,
      task.attempts,
      task.lastError,
      task.createdAt,
      task.updatedAt,
      task.expiresAt,
    );
}

export function getImageTask(ctx: StoreContext, imageTaskId: string): ImageTaskRecord | undefined {
  const row = ctx.driver.prepare('SELECT * FROM image_tasks WHERE image_task_id = ?').get(imageTaskId);
  return row === undefined ? undefined : mapImageTask(row);
}

export function requireImageTask(ctx: StoreContext, imageTaskId: string): ImageTaskRecord {
  const task = ctx.api.getImageTask(imageTaskId);
  if (task === undefined) throw new MomentsError('IMAGE_TASK_NOT_FOUND', `图片任务不存在：${imageTaskId}`);
  return task;
}

export function updateImageTask(ctx: StoreContext,
  imageTaskId: string,
  patch: Partial<Pick<ImageTaskRecord, 'provider' | 'status' | 'requiresUserAction' | 'attempts' | 'lastError' | 'updatedAt'>>,
): ImageTaskRecord {
  const assignments: string[] = ['updated_at = ?'];
  const values: unknown[] = [patch.updatedAt ?? storeTimestamp(ctx)];
  if (patch.status !== undefined) {
    assignments.push('status = ?');
    values.push(patch.status);
  }
  if (patch.provider !== undefined) {
    assignments.push('provider = ?');
    values.push(patch.provider);
  }
  if (patch.requiresUserAction !== undefined) {
    assignments.push('requires_user_action = ?');
    values.push(patch.requiresUserAction ? 1 : 0);
  }
  if (patch.attempts !== undefined) {
    assignments.push('attempts = ?');
    values.push(patch.attempts);
  }
  if (patch.lastError !== undefined) {
    assignments.push('last_error = ?');
    values.push(patch.lastError);
  }
  ctx.driver.prepare(`UPDATE image_tasks SET ${assignments.join(', ')} WHERE image_task_id = ?`).run(
    ...values,
    imageTaskId,
  );
  return ctx.api.requireImageTask(imageTaskId);
}


/** 按 SHA-256 去重插入；返回是否命中已有素材。 */
export function insertAsset(ctx: StoreContext, asset: MediaAssetRecord): { asset: MediaAssetRecord; duplicate: boolean; } {
  return ctx.tx.run(() => {
    const existing = ctx.api.getAssetBySha(asset.sha256);
    if (existing !== undefined) return { asset: existing, duplicate: true };
    ctx.driver
      .prepare(
        `INSERT INTO media_assets (asset_id, sha256, path, mime, width, height, bytes, source,
            license, prompt, provider, model, image_task_id, perceptual_hash, created_at)
           VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
      )
      .run(
        asset.assetId,
        asset.sha256,
        asset.path,
        asset.mime,
        asset.width,
        asset.height,
        asset.bytes,
        asset.source,
        asset.license,
        asset.prompt,
        asset.provider,
        asset.model,
        asset.imageTaskId,
        asset.perceptualHash,
        asset.createdAt,
      );
    return { asset, duplicate: false };
  });
}

export function getAsset(ctx: StoreContext, assetId: string): MediaAssetRecord | undefined {
  const row = ctx.driver.prepare('SELECT * FROM media_assets WHERE asset_id = ?').get(assetId);
  return row === undefined ? undefined : mapAsset(row);
}

export function requireAsset(ctx: StoreContext, assetId: string): MediaAssetRecord {
  const asset = ctx.api.getAsset(assetId);
  if (asset === undefined) throw new MomentsError('NOT_FOUND', `媒体素材不存在：${assetId}`);
  return asset;
}

export function linkAssetToTask(ctx: StoreContext, taskId: string, assetId: string, position: number): void {
  ctx.driver
    .prepare(
      `INSERT INTO task_assets (task_id, asset_id, position) VALUES (?, ?, ?)
         ON CONFLICT(task_id, asset_id) DO UPDATE SET position = excluded.position`,
    )
    .run(taskId, assetId, position);
}

export function replaceTaskAssets(ctx: StoreContext, taskId: string, assetIds: readonly string[]): void {
  ctx.tx.run(() => {
    ctx.driver.prepare('DELETE FROM task_assets WHERE task_id = ?').run(taskId);
    assetIds.forEach((assetId, index) => ctx.api.linkAssetToTask(taskId, assetId, index));
  });
}

export function listTaskAssets(ctx: StoreContext, taskId: string): MediaAssetRecord[] {
  return ctx.driver
    .prepare(
      `SELECT a.* FROM media_assets a JOIN task_assets t ON t.asset_id = a.asset_id
         WHERE t.task_id = ? ORDER BY t.position`,
    )
    .all(taskId)
    .map(mapAsset);
}

export function listRecentAssets(ctx: StoreContext, limit = 30): MediaAssetRecord[] {
  return ctx.driver
    .prepare('SELECT * FROM media_assets ORDER BY created_at DESC LIMIT ?')
    .all(Math.min(Math.max(limit, 1), 200))
    .map(mapAsset);
}

export function saveImageReview(ctx: StoreContext, assetId: string, review: { passed: boolean; flags: readonly RiskFlag[]; report: ImageReviewReport; }, at = storeTimestamp(ctx)): void {
  ctx.driver
    .prepare(
      `INSERT INTO image_reviews (asset_id, passed, flags, report, reviewed_at) VALUES (?, ?, ?, ?, ?)
         ON CONFLICT(asset_id) DO UPDATE SET passed = excluded.passed, flags = excluded.flags,
           report = excluded.report, reviewed_at = excluded.reviewed_at`,
    )
    .run(assetId, review.passed ? 1 : 0, JSON.stringify(review.flags), JSON.stringify(review.report), at);
}

export function getImageReview(ctx: StoreContext, assetId: string): ImageReviewRecord | undefined {
  const row = ctx.driver.prepare('SELECT * FROM image_reviews WHERE asset_id = ?').get(assetId);
  return row === undefined ? undefined : mapReview(row);
}
