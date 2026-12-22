import { writeDraft } from './drafts.js';
import { createHash } from 'node:crypto';
import { readFile } from 'node:fs/promises';
import { MomentsError } from '../domain/result.js';
import type { MediaAssetRecord } from '../domain/types.js';
import type { MomentsRuntime } from '../runtime.js';
import { resolveInsideRoot } from '../security/path-guard.js';
import type { RuntimeContext } from './bootstrap.js';

/** 一键创作只生成并审核候选图文，按发表模式申请审批。 */
export async function generateDraftWorkflow(ctx: RuntimeContext, input: {
  topic?: string;
  sourceType?: string;
  sourceEvidence?: string;
  motivation?: string;
  imagePrompt?: string;
}): Promise<Record<string, unknown>> {
  const created = await ctx.api.createIdea(input);
  if (created.silent || created.task === null) {
    return { silent: true, reason: created.reason, taskId: null };
  }
  const taskId = created.task.taskId;
  await writeDraft(ctx, taskId);
  if (input.imagePrompt?.trim()) {
    const image = await ctx.api.generateImageTask({ taskId, prompt: input.imagePrompt.trim() });
    if (image.requiresUserAction || image.errorCode) {
      return {
        silent: false, taskId, imagePending: image.requiresUserAction, image,
        detail: await ctx.api.taskDetail(taskId)
      };
    }
  }
  return { silent: false, taskId, ...await reviewTask(ctx, taskId) };
}

export async function composeAndReview(ctx: RuntimeContext, taskId: string, options: { tone?: string; feedback?: string; } = {}): Promise<Record<string, unknown>> {
  const composed = await ctx.api.composeDraft(taskId, options);
  return { composed, ...await reviewTask(ctx, taskId) };
}

/** 客户端：只审核（不重写）当前草稿。 */
export async function reviewTask(ctx: RuntimeContext, taskId: string): Promise<Record<string, unknown>> {
  const review = await ctx.api.reviewDraft(taskId);
  let approval: Awaited<ReturnType<MomentsRuntime['requestApproval']>> | null = null;
  if (review.passed && ctx.deps.config.publishMode === 'APPROVAL_REQUIRED') approval = await ctx.api.requestApproval(taskId);
  return { review, approval, detail: await ctx.api.taskDetail(taskId) };
}

/** 读取媒体素材原始字节（仅供本机管理客户端，需管理令牌）。 */
export async function assetBytes(ctx: RuntimeContext, assetId: string): Promise<{ bytes: Uint8Array; mime: string; asset: MediaAssetRecord; }> {
  const asset = ctx.deps.store.requireAsset(assetId);
  const file = resolveInsideRoot(ctx.deps.dataDir, asset.path, '素材文件');
  const bytes = await readFile(file);
  const hash = createHash('sha256').update(bytes).digest('hex');
  if (hash !== asset.sha256) {
    throw new MomentsError('IMAGE_INVALID', '素材文件内容与数据库 SHA-256 不一致，已拒绝读取', {
      details: { assetId },
    });
  }
  return { bytes, mime: asset.mime, asset };
}
