import type { ContentReviewer } from '../brain/content-reviewer.js';
import type { IdeaCandidate } from '../brain/idea-generator.js';
import { computeAssetManifestHash, computeContentHash, newId } from '../domain/ids.js';
import { MomentsError } from '../domain/result.js';
import type { TaskRecord } from '../domain/types.js';
import type { RuntimeContext } from './bootstrap.js';
import { contextFor } from './health.js';
import { assertActive, iso, memoryTexts } from './policy.js';

export async function composeDraft(ctx: RuntimeContext, taskId: string, options: { tone?: string; feedback?: string; } = {}): Promise<{
  task: TaskRecord;
  draftText: string;
  review: Awaited<ReturnType<ContentReviewer['review']>>;
}> {
  const { task, draftText, context, idea } = await writeDraft(ctx, taskId, options);
  const review = await ctx.reviewer.review({ text: draftText, idea, context });
  return { task, draftText, review };
}

/** Workflows perform their mandatory review after assets are attached. */
export async function writeDraft(ctx: RuntimeContext, taskId: string, options: { tone?: string; feedback?: string } = {}) {
  assertActive(ctx);
  if (ctx.composingTasks.has(taskId)) throw new MomentsError('CONFLICT', '该任务正在创作');
  ctx.composingTasks.add(taskId);
  try {
    return await composeDraftInner(ctx, taskId, options);
  } finally {
    ctx.composingTasks.delete(taskId);
  }
}

async function composeDraftInner(ctx: RuntimeContext, taskId: string, options: { tone?: string; feedback?: string }) {
  const task = ctx.deps.store.requireTask(taskId);
  if (!['IDEA_CREATED', 'DRAFTING', 'DRAFT_READY', 'IMAGE_READY', 'READY_FOR_APPROVAL', 'READY_TO_PUBLISH', 'APPROVED'].includes(task.state)) {
    throw new MomentsError('CONFLICT', `任务状态 ${task.state} 不允许创作草稿`);
  }
  const ideaRecord = ctx.deps.store.getIdeaByTask(taskId);
  if (ideaRecord === undefined) throw new MomentsError('NOT_FOUND', '任务没有候选想法');
  const idea: IdeaCandidate = {
    ideaId: ideaRecord.ideaId,
    topic: ideaRecord.topic,
    motivation: ideaRecord.motivation,
    sourceType: ideaRecord.sourceType,
    sourceEvidence: ideaRecord.sourceEvidence,
    scores: {
      novelty: ideaRecord.noveltyScore,
      persona: ideaRecord.personaScore,
      relevance: ideaRecord.relevanceScore,
      expressionValue: 0.6,
      emotionalValue: 0.5,
      timeliness: 0.4,
      duplicatePenalty: 0,
    },
    riskFlags: ideaRecord.riskFlags,
    createdAt: ideaRecord.createdAt,
  };
  const previousDraft = ctx.deps.store.getCurrentDraftForTask(taskId);
  if (task.state !== 'DRAFTING') {
    ctx.deps.store.runInTransaction(() => {
      for (const approval of ctx.deps.store.listApprovalsForTask(taskId)) {
        ctx.deps.store.decideApproval(approval.approvalId, 'superseded', ['pending', 'approved'], iso(ctx));
      }
      ctx.deps.store.transitionTask(taskId, {
        nextState: 'DRAFTING',
        actor: 'agent',
        reason: '开始创作草稿',
        metadata: {},
        patch: { approvalId: null, contentHash: null, assetManifestHash: null },
      });
    });
  }
  const context = await contextFor(ctx);
  const composed = await ctx.composer.compose({
    idea,
    tone: options.tone,
    recentTexts: context.recentTexts,
    feedback: options.feedback,
    memories: memoryTexts(ctx),
    socialContext: ctx.chatMemory.composeBrief(),
  });
  try {
    // 硬门禁：不允许把聊天原话或真实昵称写进公开朋友圈。
    ctx.chatMemory.assertNoLeak(composed.text, '草稿');
  } catch (error) {
    ctx.deps.store.appendAudit({
      at: iso(ctx),
      actor: 'agent',
      action: 'draft_privacy_blocked',
      taskId,
      previousState: null,
      nextState: null,
      reason: error instanceof Error ? error.message : '草稿疑似包含聊天隐私',
      metadata: {},
    });
    throw error;
  }
  assertActive(ctx);
  if (ctx.deps.store.requireTask(taskId).state !== 'DRAFTING') {
    throw new MomentsError('CONFLICT', '创作期间任务状态已变化');
  }
  const draftHash = computeContentHash({ text: composed.text, assetHashes: [], visibility: task.visibility, accountId: '' });
  const draft = previousDraft
    ? ctx.deps.store.updateDraftText(previousDraft.draftId, composed.text, draftHash, composed.tone)
    : ctx.deps.store.createDraft(
      {
        draftId: newId('draft'),
        taskId,
        ideaId: idea.ideaId,
        version: 1,
        text: composed.text,
        tone: composed.tone,
        createdAt: iso(ctx),
        updatedAt: iso(ctx),
      },
      draftHash,
    );
  const updated = ctx.deps.store.transitionTask(taskId, {
    nextState: 'DRAFT_READY',
    actor: 'agent',
    reason: '草稿创作完成',
    metadata: { draftId: draft.draftId, tone: composed.tone },
    patch: { draftId: draft.draftId },
  });
  return { task: updated.task, draftText: composed.text, context, idea };
}

export async function reviewDraft(ctx: RuntimeContext, taskId: string): Promise<{
  task: TaskRecord;
  passed: boolean;
  notes: readonly string[];
  flags: readonly string[];
}> {
  assertActive(ctx);
  const task = ctx.deps.store.requireTask(taskId);
  const unbound = !task.accountId && !task.approvalId && ['READY_TO_PUBLISH', 'READY_FOR_APPROVAL'].includes(task.state);
  if (unbound && !await ctx.api.resolveAccountId()) {
    throw new MomentsError('ACCOUNT_MISMATCH', '请连接桌面执行器并登录微信，再重新审核绑定账号');
  }
  if (!unbound && !['DRAFT_READY', 'IMAGE_READY', 'REVIEWING'].includes(task.state)) {
    throw new MomentsError('CONFLICT', `任务状态 ${task.state} 不允许审核`);
  }
  const draft = ctx.deps.store.requireCurrentDraft(taskId);
  const ideaRecord = ctx.deps.store.getIdeaByTask(taskId);
  if (ideaRecord === undefined) throw new MomentsError('NOT_FOUND', '任务没有候选想法');
  const idea: IdeaCandidate = {
    ideaId: ideaRecord.ideaId,
    topic: ideaRecord.topic,
    motivation: ideaRecord.motivation,
    sourceType: ideaRecord.sourceType,
    sourceEvidence: ideaRecord.sourceEvidence,
    scores: {
      novelty: ideaRecord.noveltyScore,
      persona: ideaRecord.personaScore,
      relevance: ideaRecord.relevanceScore,
      expressionValue: 0.6,
      emotionalValue: 0.5,
      timeliness: 0.4,
      duplicatePenalty: 0,
    },
    riskFlags: ideaRecord.riskFlags,
    createdAt: ideaRecord.createdAt,
  };
  if (task.state !== 'REVIEWING') {
    ctx.deps.store.transitionTask(taskId, {
      nextState: 'REVIEWING',
      actor: 'agent',
      reason: '开始审核草稿',
      metadata: { draftId: draft.draftId },
    });
  }
  const context = await contextFor(ctx);
  const review = await ctx.reviewer.review({ text: draft.text, idea, context });
  assertActive(ctx);
  if (ctx.deps.store.requireTask(taskId).state !== 'REVIEWING') {
    throw new MomentsError('CONFLICT', '审核期间任务状态已变化');
  }
  const assets = ctx.deps.store.listTaskAssets(taskId);
  const accountId = (await ctx.api.resolveAccountId()) ?? '';
  assertActive(ctx);
  const contentHash = computeContentHash({
    text: draft.text,
    assetHashes: assets.map((asset) => asset.sha256),
    visibility: task.visibility,
    accountId,
  });
  const assetManifestHash = computeAssetManifestHash(assets.map((asset) => asset.sha256));
  ctx.deps.store.appendAudit({
    at: iso(ctx),
    actor: 'agent',
    action: 'draft_reviewed',
    taskId,
    previousState: 'REVIEWING',
    nextState: review.passed ? (ctx.deps.config.publishMode === 'POLICY_AUTONOMOUS' ? 'READY_TO_PUBLISH' : 'READY_FOR_APPROVAL') : 'DRAFTING',
    reason: review.passed ? '审核通过' : '审核未通过',
    metadata: {
      flags: review.flags,
      llmReviewed: review.llmReviewed,
      notes: review.notes,
      contentHash,
    },
  });
  if (!review.passed) {
    ctx.deps.store.transitionTask(taskId, {
      nextState: 'DRAFTING',
      actor: 'agent',
      reason: `审核未通过：${review.notes[0] ?? ''}`,
      metadata: { flags: review.flags },
    });
    return { task: ctx.deps.store.requireTask(taskId), passed: false, notes: review.notes, flags: review.flags };
  }
  const updated = ctx.deps.store.transitionTask(taskId, {
    nextState: ctx.deps.config.publishMode === 'POLICY_AUTONOMOUS' ? 'READY_TO_PUBLISH' : 'READY_FOR_APPROVAL',
    actor: 'agent',
    reason: ctx.deps.config.publishMode === 'POLICY_AUTONOMOUS' ? '内容审核通过，等待直接发表' : '审核通过，等待后续处理',
    metadata: { flags: review.flags, llmReviewed: review.llmReviewed },
    patch: {
      contentHash,
      assetManifestHash,
      accountId: accountId === '' ? null : accountId,
    },
  });
  return { task: updated.task, passed: true, notes: review.notes, flags: review.flags };
}
