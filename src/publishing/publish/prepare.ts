import { mkdirSync } from 'node:fs';
import path from 'node:path';
import { computeIdempotencyKey, newId } from '../../domain/ids.js';
import { MomentsError } from '../../domain/result.js';
import { assertPublishDecision, effectivePublishMode } from '../publish-policy.js';
import type { PublisherContext } from './context.js';
import { findApproval, policyContext, snapshotFor } from './guards.js';
import { type PrepareOutcome, RETRYABLE_DESKTOP_CODES, mapDesktopErrorCode } from './outcomes.js';

export async function prepareExclusive(ctx: PublisherContext, taskId: string, actor: string): Promise<PrepareOutcome> {
  const task = ctx.store.requireTask(taskId);
  if (task.state === 'PREPARED') {
    const prepared = ctx.store.listAttemptsForTask(taskId).find((attempt) => attempt.state === 'PREPARED');
    if (prepared !== undefined) {
      return {
        attempt: prepared,
        task,
        prepared: true,
        screenshotPath: prepared.screenshotPath,
        textMatched: true,
        imageCount: ctx.store.listTaskAssets(taskId).length,
        warnings: ['任务已经准备完成，返回既有结果（幂等）'],
        idempotent: true,
      };
    }
  }
  const requiresApproval = ctx.config.publishMode === 'APPROVAL_REQUIRED';
  if (!(requiresApproval ? ['APPROVED', 'QUEUED'] : ['READY_FOR_APPROVAL', 'READY_TO_PUBLISH', 'APPROVED', 'QUEUED']).includes(task.state)) {
    throw new MomentsError('CONFLICT', `任务状态 ${task.state} 不允许准备`, {
      details: { taskId, state: task.state },
    });
  }
  const snapshot = snapshotFor(ctx, task);
  const approval = requiresApproval ? findApproval(ctx, taskId, null) : null;
  if (approval) ctx.approvalService.validateOwner(approval, 'manual_admin', approval.ownerId);
  const context = await policyContext(ctx, task, snapshot, approval);
  assertPublishDecision(ctx.policy.evaluatePrepare(context));

  const idempotencyKey = computeIdempotencyKey({
    taskId,
    contentHash: snapshot.contentHash,
    accountId: snapshot.accountId,
    mode: effectivePublishMode(ctx.config, ctx.env),
  });
  const existing = ctx.store.findAttemptByIdempotencyKey(idempotencyKey);
  if (existing !== undefined) {
    if (existing.state === 'UNCERTAIN' || existing.state === 'PUBLISHING') {
      throw new MomentsError('UNCERTAIN_REQUIRES_MANUAL_CHECK', '已有发布结果不确定的尝试，必须先人工核对', {
        details: { attemptId: existing.attemptId, state: existing.state },
      });
    }
    if (existing.state === 'VERIFIED' || existing.state === 'PUBLISHED') {
      throw new MomentsError('DUPLICATE_PUBLISH', '相同内容已经发布过，禁止重复准备/发表', {
        details: { attemptId: existing.attemptId },
      });
    }
  }
  const { attempt } = ctx.store.createAttempt({
    attemptId: newId('att'),
    taskId,
    approvalId: approval?.approvalId ?? null,
    idempotencyKey,
    contentHash: snapshot.contentHash,
    assetManifestHash: snapshot.assetManifestHash,
    accountId: snapshot.accountId,
    mode: effectivePublishMode(ctx.config, ctx.env),
    now: ctx.clock(),
  });
  ctx.store.updateAttempt(attempt.attemptId, { state: 'PREPARING' });

  if (task.state !== 'QUEUED') {
    ctx.store.transitionTask(taskId, {
      nextState: 'QUEUED',
      actor,
      reason: '进入发布准备队列',
      metadata: { attemptId: attempt.attemptId },
    });
  }
  ctx.store.transitionTask(taskId, {
    nextState: 'PREPARING',
    actor,
    reason: '开始准备朋友圈编辑界面（不会发表）',
    metadata: { attemptId: attempt.attemptId, idempotencyKey },
    patch: {
      approvalId: approval?.approvalId ?? null,
      contentHash: snapshot.contentHash,
      assetManifestHash: snapshot.assetManifestHash,
      accountId: snapshot.accountId,
    },
  });

  const screenshotDir = path.join(ctx.dataDir, 'desktop', 'screenshots');
  mkdirSync(screenshotDir, { recursive: true });
  const assetPaths = snapshot.assets.map((asset) => asset.path);
  let result;
  try {
    result = await ctx.desktop.prepare({
      taskId,
      attemptId: attempt.attemptId,
      text: snapshot.text,
      assetPaths,
      visibility: snapshot.visibility,
      contentHash: snapshot.contentHash,
      accountId: snapshot.accountId,
      screenshotDir,
    });
  } catch (error) {
    // 准备阶段调用失败：桌面执行器可能部分完成编辑，但绝未点击发表。
    ctx.store.updateAttempt(attempt.attemptId, { state: 'FAILED', errorCode: error instanceof Error ? error.name : 'DESKTOP_UNAVAILABLE' });
    try {
      ctx.store.transitionTask(taskId, {
        nextState: 'QUEUED',
        actor,
        reason: '准备阶段调用失败，可重试（未发表）',
        metadata: { error: error instanceof Error ? error.message : 'unknown' },
      });
    } catch {
      // 状态可能已被取消
    }
    throw error instanceof MomentsError
      ? error
      : new MomentsError('DESKTOP_UNAVAILABLE', error instanceof Error ? error.message : '桌面执行器调用失败', {
        retryable: true,
      });
  }
  if (result.ok && result.prepared) {
    ctx.store.updateAttempt(attempt.attemptId, {
      state: 'PREPARED',
      screenshotPath: result.screenshotPath,
    });
    const updated = ctx.store.transitionTask(taskId, {
      nextState: 'PREPARED',
      actor: 'desktop',
      reason: '图文准备完成，等待所有者发表授权',
      metadata: { attemptId: attempt.attemptId, screenshotPath: result.screenshotPath },
    });
    ctx.store.appendAudit({
      at: ctx.clock().toISOString(),
      actor: 'desktop',
      action: 'desktop_prepared',
      taskId,
      previousState: 'PREPARING',
      nextState: 'PREPARED',
      reason: result.message,
      metadata: { attemptId: attempt.attemptId, imageCount: result.imageCount },
    });
    return {
      attempt: ctx.store.requireAttempt(attempt.attemptId),
      task: updated.task,
      prepared: true,
      screenshotPath: result.screenshotPath,
      textMatched: result.textMatched,
      imageCount: result.imageCount,
      warnings: result.warnings,
      idempotent: false,
    };
  }

  const retryable = result.errorCode !== null && RETRYABLE_DESKTOP_CODES.has(result.errorCode);
  ctx.store.updateAttempt(attempt.attemptId, { state: 'FAILED', errorCode: result.errorCode });
  try {
    ctx.store.transitionTask(taskId, {
      nextState: retryable ? 'QUEUED' : 'FAILED',
      actor: 'desktop',
      reason: result.message,
      metadata: { attemptId: attempt.attemptId, errorCode: result.errorCode },
      patch: { errorCode: result.errorCode, errorMessage: result.message },
    });
  } catch {
    // 状态已变化时保持审计与错误返回
  }
  throw new MomentsError(mapDesktopErrorCode(result.errorCode), result.message, {
    retryable,
    details: { attemptId: attempt.attemptId, errorCode: result.errorCode, warnings: result.warnings },
  });
}
