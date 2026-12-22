import { mkdir } from 'node:fs/promises';
import path from 'node:path';
import { newId } from '../domain/ids.js';
import { MomentsError } from '../domain/result.js';
import type { ImageTaskRecord, MediaAssetRecord, TaskRecord } from '../domain/types.js';
import { PROVIDER_KIND_TO_NAME, PROVIDER_NAME_TO_KIND } from '../image/providers/index.js';
import { resolveInsideRoot } from '../security/path-guard.js';
import { redactSecrets } from '../security/redaction.js';
import type { RuntimeContext } from './bootstrap.js';
import { buildImagePrompt } from './image-prompts.js';
import { assertActive, iso, runtimeNow } from './policy.js';

export async function ensureImageState(ctx: RuntimeContext, task: TaskRecord, target: 'IMAGE_PENDING' | 'IMAGE_READY'): Promise<TaskRecord> {
  let current = task;
  if (current.state === 'DRAFT_READY' || (current.state === 'IMAGE_READY' && target === 'IMAGE_PENDING')) {
    current = ctx.deps.store.transitionTask(current.taskId, {
      nextState: 'IMAGE_REQUIRED',
      actor: 'agent',
      reason: '需要图片素材',
      metadata: {},
    }).task;
  }
  if (current.state === 'IMAGE_REQUIRED' && target === 'IMAGE_PENDING') {
    current = ctx.deps.store.transitionTask(current.taskId, {
      nextState: 'IMAGE_PENDING',
      actor: 'agent',
      reason: '正在准备配图',
      metadata: {},
    }).task;
  }
  if ((current.state === 'IMAGE_REQUIRED' || current.state === 'IMAGE_PENDING') && target === 'IMAGE_READY') {
    current = ctx.deps.store.transitionTask(current.taskId, {
      nextState: 'IMAGE_READY',
      actor: 'agent',
      reason: '图片素材已就绪',
      metadata: {},
    }).task;
  }
  return current;
}

export async function generateImageTask(ctx: RuntimeContext, input: {
  taskId: string;
  operation?: 'generate' | 'edit';
  referenceAssetIds?: readonly string[];
  maxUsd?: number;
  prompt?: string;
  aspectRatio?: string;
  styleProfile?: string;
  provider?: string;
}): Promise<{
  task: TaskRecord;
  imageTask: ImageTaskRecord;
  assets: readonly MediaAssetRecord[];
  requiresUserAction: boolean;
  message: string;
  errorCode: string | null;
}> {
  const task = ctx.deps.store.requireTask(input.taskId);
  if (!['DRAFT_READY', 'IMAGE_REQUIRED', 'IMAGE_PENDING', 'IMAGE_READY'].includes(task.state)) {
    throw new MomentsError('CONFLICT', `任务状态 ${task.state} 不允许生成图片`);
  }
  const draft = ctx.deps.store.requireCurrentDraft(task.taskId);
  if (input.maxUsd !== undefined && (!Number.isFinite(input.maxUsd) || input.maxUsd <= 0)) {
    throw new MomentsError('INVALID_INPUT', '单次图片预算必须是正数');
  }
  const references = input.referenceAssetIds ?? [];
  if (input.operation !== undefined && !['generate', 'edit'].includes(input.operation)) throw new MomentsError('INVALID_INPUT', '未知图片操作');
  if (references.length > 9 || (input.operation === 'edit' && references.length === 0)) throw new MomentsError('INVALID_INPUT', '编辑需要 1 至 9 个参考素材');
  for (const assetId of references) ctx.deps.store.requireAsset(assetId);
  const aspectRatio = input.aspectRatio ?? '1:1';
  if (!ctx.deps.config.images.allowedAspectRatios.includes(aspectRatio)) {
    throw new MomentsError('INVALID_INPUT', `不支持的图片比例：${aspectRatio}`);
  }
  let prompt = input.prompt?.trim() ?? '';
  if (prompt === '') prompt = await buildImagePrompt(ctx, draft.text, input.styleProfile);
  assertActive(ctx);
  if (input.operation === 'edit') prompt = `编辑参考素材 ${references.join(', ')}，保持人物身份特征。\n${prompt}`;
  if (prompt.length > 2000) throw new MomentsError('INVALID_INPUT', '图片提示词过长（最多 2000 字符）');
  const providerName = input.provider ?? ctx.deps.config.images.providers[0] ?? 'manual-subscription';
  const provider = PROVIDER_NAME_TO_KIND[providerName] ??
    (Object.hasOwn(PROVIDER_KIND_TO_NAME, providerName) ? providerName as ImageTaskRecord['provider'] : null);
  if (provider === null) throw new MomentsError('INVALID_INPUT', '未知的图片 Provider');
  const now = runtimeNow(ctx);
  const imageTask: ImageTaskRecord = {
    imageTaskId: newId('imgtask'),
    draftId: draft.draftId,
    taskId: task.taskId,
    prompt,
    negativePrompt: '',
    aspectRatio,
    resolution: '1024x1024',
    styleProfile: input.styleProfile ?? '',
    provider,
    status: 'PENDING',
    requiresUserAction: false,
    attempts: 1,
    lastError: null,
    createdAt: now.toISOString(),
    updatedAt: now.toISOString(),
    expiresAt: new Date(now.getTime() + 24 * 60 * 60_000).toISOString(),
  };
  ctx.deps.store.insertImageTask(imageTask);
  let current = await ensureImageState(ctx, task, 'IMAGE_PENDING');
  const generation = await ctx.deps.image.generate({
    operation: input.operation,
    taskId: imageTask.imageTaskId,
    prompt,
    negativePrompt: '',
    aspectRatio,
    resolution: imageTask.resolution,
    referenceImages: references,
    maxUsd: input.maxUsd,
    styleProfile: imageTask.styleProfile,
    privacyLevel: 'private',
    targetProvider: input.provider === undefined ? undefined : provider,
    maxAttempts: 2,
    signal: ctx.abort.signal,
  });
  assertActive(ctx);
  if (generation.result.status === 'awaiting_user' || generation.result.requiresUserAction) {
    ctx.deps.store.updateImageTask(imageTask.imageTaskId, {
      status: 'AWAITING_USER',
      requiresUserAction: true,
      lastError: null,
      updatedAt: iso(ctx),
    });
    await mkdir(resolveInsideRoot(ctx.deps.dataDir, path.join('imports', imageTask.imageTaskId)), { recursive: true });
    await ctx.deps.ownerChannel.sendText([
      '【朋友圈配图任务】', `任务：${imageTask.imageTaskId}`, `正文任务：${task.taskId}`,
      prompt, input.operation === 'edit' ? `编辑参考素材：${references.join(', ')}；保持人物身份特征。请在客户端手动选择这些素材。` : '请在已授权的图像客户端生图，再显式指定该图片任务 ID 导入。不会关联任意最近图片。',
      `本地导入目录：imports/${imageTask.imageTaskId}/`,
    ].join('\n')).catch((error: unknown) => {
      ctx.deps.logger.warn('配图通知发送失败', { error: redactSecrets(String(error)) });
    });
    return {
      task: current,
      imageTask: ctx.deps.store.requireImageTask(imageTask.imageTaskId),
      assets: [],
      requiresUserAction: true,
      message: generation.result.message,
      errorCode: null,
    };
  }
  if (generation.result.status !== 'ready' || generation.assets.length === 0) {
    const errorCode = generation.result.errorCode ?? 'IMAGE_INVALID';
    const message = generation.result.status === 'ready' ? '图片服务未返回可用素材' : generation.result.message;
    ctx.deps.store.updateImageTask(imageTask.imageTaskId, {
      status: generation.result.status === 'cancelled' ? 'CANCELLED' : 'FAILED',
      lastError: errorCode,
      updatedAt: iso(ctx),
    });
    try {
      ctx.deps.store.transitionTask(task.taskId, {
        nextState: 'FAILED',
        actor: 'agent',
        reason: message,
        metadata: { imageTaskId: imageTask.imageTaskId, errorCode },
        patch: { errorCode, errorMessage: message },
      });
    } catch {
      // 保持原状态
    }
    return {
      task: ctx.deps.store.requireTask(task.taskId),
      imageTask: ctx.deps.store.requireImageTask(imageTask.imageTaskId),
      assets: [],
      requiresUserAction: false,
      message,
      errorCode,
    };
  }
  const reviewed: MediaAssetRecord[] = [];
  for (const asset of generation.assets) {
    const review = await ctx.deps.image.reviewAsset(asset.assetId, { text: draft.text });
    if (review.passed) reviewed.push(asset);
  }
  if (reviewed.length === 0) {
    ctx.deps.store.updateImageTask(imageTask.imageTaskId, {
      status: 'REVIEWING',
      lastError: 'IMAGE_REVIEW_FAILED',
      updatedAt: iso(ctx),
    });
    return {
      task: current,
      imageTask: ctx.deps.store.requireImageTask(imageTask.imageTaskId),
      assets: [],
      requiresUserAction: false,
      message: '图片审核未通过，未加入朋友圈素材',
      errorCode: 'IMAGE_REVIEW_FAILED',
    };
  }
  ctx.deps.store.replaceTaskAssets(task.taskId, reviewed.map((asset) => asset.assetId));
  ctx.deps.store.updateImageTask(imageTask.imageTaskId, { status: 'READY', updatedAt: iso(ctx) });
  current = await ensureImageState(ctx, ctx.deps.store.requireTask(task.taskId), 'IMAGE_READY');
  return {
    task: current,
    imageTask: ctx.deps.store.requireImageTask(imageTask.imageTaskId),
    assets: reviewed,
    requiresUserAction: false,
    message: generation.result.message,
    errorCode: null,
  };
}
