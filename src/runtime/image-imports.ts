import { readdir } from 'node:fs/promises';
import path from 'node:path';
import type { ImageFacade } from '../adapters/types.js';
import { MomentsError } from '../domain/result.js';
import type { ImageTaskRecord, MediaAssetRecord, TaskRecord } from '../domain/types.js';
import { resolveInsideRoot } from '../security/path-guard.js';
import { redactSecrets } from '../security/redaction.js';
import type { RuntimeContext } from './bootstrap.js';
import { ensureImageState } from './image-tasks.js';
import { assertActive, iso, runtimeNow } from './policy.js';

export async function importImage(ctx: RuntimeContext, input: {
  taskId?: string;
  imageTaskId?: string;
  path?: string;
  base64?: string;
  mime?: string;
  license?: string;
  source?: MediaAssetRecord['source'];
}): Promise<{ task: TaskRecord | null; asset: MediaAssetRecord; duplicate: boolean; review: Awaited<ReturnType<ImageFacade['reviewAsset']>>; }> {
  if (input.path === undefined && input.base64 === undefined) {
    throw new MomentsError('INVALID_INPUT', '必须提供图片路径或 base64 数据');
  }
  let task: TaskRecord | null = null;
  let imageTask: ImageTaskRecord | null = null;
  if (input.taskId !== undefined) {
    task = ctx.deps.store.requireTask(input.taskId);
    if (['PUBLISHED', 'CANCELLED', 'FAILED', 'EXPIRED'].includes(task.state)) {
      throw new MomentsError('CONFLICT', `任务状态 ${task.state} 不允许导入图片`);
    }
  }
  if (input.imageTaskId !== undefined) {
    imageTask = ctx.deps.store.requireImageTask(input.imageTaskId);
    if (task !== null && imageTask.taskId !== task.taskId) {
      throw new MomentsError('IMAGE_TASK_NOT_FOUND', '图片任务与目标任务不匹配');
    }
    if (imageTask.status === 'EXPIRED' || new Date(imageTask.expiresAt).getTime() <= runtimeNow(ctx).getTime()) {
      throw new MomentsError('IMAGE_TASK_EXPIRED', '图片任务已过期');
    }
    task ??= ctx.deps.store.requireTask(imageTask.taskId);
  }
  if (task !== null && !['DRAFT_READY', 'IMAGE_REQUIRED', 'IMAGE_PENDING', 'IMAGE_READY'].includes(task.state)) {
    throw new MomentsError('CONFLICT', '仅未审批的草稿可导入图片，请重新创建草稿后审批');
  }
  const license = input.license ?? 'owner-authorized';
  let imported;
  if (input.base64 !== undefined) {
    const bytes = Buffer.from(input.base64, 'base64');
    if (bytes.length === 0) throw new MomentsError('IMAGE_INVALID', 'base64 图片数据为空');
    imported = await ctx.deps.image.importBytes({
      bytes,
      declaredMime: input.mime ?? 'image/png',
      source: input.source ?? 'owner_upload',
      license,
      prompt: '',
      provider: 'local-import',
      model: '',
      imageTaskId: imageTask?.imageTaskId ?? null,
      originalFileName: 'import.png',
    });
  } else {
    imported = await ctx.deps.image.importFromPath({
      path: input.path as string,
      source: input.source ?? 'owner_upload',
      license,
      prompt: '',
      provider: 'local-import',
      model: '',
      imageTaskId: imageTask?.imageTaskId ?? null,
    });
  }
  const review = await ctx.deps.image.reviewAsset(imported.asset.assetId, {
    text: task === null ? undefined : ctx.deps.store.requireCurrentDraft(task.taskId).text,
    declaredMime: input.mime,
  });
  if (task !== null) {
    assertActive(ctx);
    task = ctx.deps.store.requireTask(task.taskId);
    if (!['DRAFT_READY', 'IMAGE_REQUIRED', 'IMAGE_PENDING', 'IMAGE_READY'].includes(task.state)) {
      throw new MomentsError('CONFLICT', '图片审核期间任务已取消或进入审批，拒绝关联');
    }
    if (!review.passed) {
      throw new MomentsError('IMAGE_REVIEW_FAILED', `图片未通过审核：${review.notes.join('；') || '未知原因'}`, {
        details: { flags: review.flags, assetId: imported.asset.assetId },
      });
    }
    const existing = ctx.deps.store.listTaskAssets(task.taskId);
    if (existing.length >= ctx.deps.config.policy.maxImages) {
      throw new MomentsError('INVALID_INPUT', `图片数量超过上限 ${ctx.deps.config.policy.maxImages}`);
    }
    ctx.deps.store.replaceTaskAssets(task.taskId, [...new Set([...existing.map((asset) => asset.assetId), imported.asset.assetId])]);
    if (task.state === 'DRAFT_READY') {
      ctx.deps.store.transitionTask(task.taskId, {
        nextState: 'IMAGE_REQUIRED',
        actor: 'agent',
        reason: '导入图片素材',
        metadata: { assetId: imported.asset.assetId },
      });
    }
    if (['IMAGE_REQUIRED', 'IMAGE_PENDING'].includes(ctx.deps.store.requireTask(task.taskId).state)) {
      task = await ensureImageState(ctx, ctx.deps.store.requireTask(task.taskId), 'IMAGE_READY');
    } else {
      task = ctx.deps.store.requireTask(task.taskId);
    }
    if (imageTask !== null) {
      ctx.deps.store.updateImageTask(imageTask.imageTaskId, { status: 'READY', updatedAt: iso(ctx) });
    }
  }
  return { task, asset: imported.asset, duplicate: imported.duplicate, review };
}

export async function selectImages(ctx: RuntimeContext, taskId: string, assetIds: readonly string[]): Promise<{ task: TaskRecord; assets: readonly MediaAssetRecord[]; }> {
  const task = ctx.deps.store.requireTask(taskId);
  if (!['DRAFT_READY', 'IMAGE_REQUIRED', 'IMAGE_PENDING', 'IMAGE_READY'].includes(task.state)) {
    throw new MomentsError('CONFLICT', `任务状态 ${task.state} 不允许选择图片`);
  }
  if (assetIds.length > ctx.deps.config.policy.maxImages) {
    throw new MomentsError('INVALID_INPUT', `图片数量超过上限 ${ctx.deps.config.policy.maxImages}`);
  }
  const assets: MediaAssetRecord[] = [];
  for (const assetId of assetIds) {
    const asset = ctx.deps.store.requireAsset(assetId);
    const review = ctx.deps.store.getImageReview(assetId);
    if (review === undefined || !review.passed) {
      throw new MomentsError('IMAGE_REVIEW_FAILED', `图片 ${assetId} 尚未通过审核，不能加入朋友圈`);
    }
    assets.push(asset);
  }
  ctx.deps.store.replaceTaskAssets(taskId, assetIds);
  let current = task;
  if (current.state === 'DRAFT_READY') {
    current = ctx.deps.store.transitionTask(taskId, {
      nextState: 'IMAGE_REQUIRED',
      actor: 'agent',
      reason: '选择图片素材',
      metadata: {},
    }).task;
  }
  if (['IMAGE_REQUIRED', 'IMAGE_PENDING'].includes(current.state)) {
    current = ctx.deps.store.transitionTask(taskId, {
      nextState: 'IMAGE_READY',
      actor: 'agent',
      reason: '图片素材已选定',
      metadata: { count: assetIds.length },
    }).task;
  }
  return { task: current, assets };
}

/** 目录名必须是显式图片任务 ID；只处理仍在等待用户的任务。 */
export async function scanImageImports(ctx: RuntimeContext): Promise<number> {
  if (ctx.importsRunning) return 0;
  ctx.importsRunning = true;
  try { return await scanImageImportsExclusive(ctx); }
  finally { ctx.importsRunning = false; }
}

export async function scanImageImportsExclusive(ctx: RuntimeContext): Promise<number> {
  if (ctx.stopped || ctx.control.paused || ctx.control.killSwitch) return 0;
  let imported = 0;
  for (const task of ctx.deps.store.listTasks(['IMAGE_PENDING'], 500)) {
    for (const imageTask of ctx.deps.store.listImageTasksByTask(task.taskId)) {
      if (imageTask.status !== 'AWAITING_USER') continue;
      if (new Date(imageTask.expiresAt).getTime() <= runtimeNow(ctx).getTime()) {
        ctx.deps.store.updateImageTask(imageTask.imageTaskId, { status: 'EXPIRED' });
        continue;
      }
      const relative = path.join('imports', imageTask.imageTaskId);
      const directory = resolveInsideRoot(ctx.deps.dataDir, relative, '图片任务目录');
      const files = await readdir(directory).catch(() => [] as string[]);
      for (const file of files.filter((name) => /\.(png|jpe?g|webp)$/i.test(name)).sort()) {
        assertActive(ctx);
        try {
          await ctx.api.importImage({ imageTaskId: imageTask.imageTaskId, path: path.join(relative, file) });
          imported++;
          await ctx.api.reviewTask(task.taskId);
          break;
        } catch (error) {
          ctx.deps.logger.warn('图片任务目录导入失败', { imageTaskId: imageTask.imageTaskId, error: redactSecrets(String(error)) });
        }
      }
    }
  }
  return imported;
}
