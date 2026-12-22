import { assertKnownSourceType, type IdeaCandidate } from '../brain/idea-generator.js';
import { newId } from '../domain/ids.js';
import { MomentsError } from '../domain/result.js';
import type { TaskRecord } from '../domain/types.js';
import type { RuntimeContext } from './bootstrap.js';
import { assertActive, decisionContext, iso, memoryTexts } from './policy.js';

/**
   * 创建候选想法。若模型判断没有值得表达的内容，返回 silent=true，而不是硬造一条。
   */
export async function createIdea(ctx: RuntimeContext, input: {
  topic?: string;
  sourceType?: string;
  sourceEvidence?: string;
  motivation?: string;
}): Promise<{ task: TaskRecord | null; idea: IdeaCandidate | null; silent: boolean; reason: string; }> {
  if (ctx.control.killSwitch) throw new MomentsError('KILL_SWITCH_ACTIVE', '全局 Kill Switch 已启用，禁止创建新任务');
  if (ctx.control.paused) throw new MomentsError('PAUSED', '系统已暂停，禁止创建新任务');
  const context = await decisionContext(ctx);
  const canCreate = ctx.decision.canCreateNow(context);
  if (!canCreate.allowed) {
    return { task: null, idea: null, silent: true, reason: canCreate.reason };
  }
  const ownerTopics = input.topic === undefined ? [] : [input.topic];
  // 社交记忆按配置间隔惰性同步；失败只降级为“本次没有聊天信号”，不影响创作。
  await ctx.chatMemory.maybeAutoSync().catch((error: unknown) => {
    ctx.deps.logger.warn('社交记忆自动同步失败，本次不使用聊天信号', {
      error: error instanceof Error ? error.message : 'unknown',
    });
  });
  const result = await ctx.ideaGenerator.generate({
    ownerTopics,
    savedOpinions: memoryTexts(ctx),
    recentTexts: context.recentTexts,
    chatSignals: ctx.chatMemory.ideaSignals(),
    count: input.topic === undefined ? 3 : 1,
  });
  if (result.candidates.length === 0) {
    ctx.deps.store.appendAudit({
      at: iso(ctx),
      actor: 'agent',
      action: 'idea_silence',
      taskId: null,
      previousState: null,
      nextState: null,
      reason: result.silentReason ?? '没有值得表达的内容',
      metadata: {},
    });
    return { task: null, idea: null, silent: true, reason: result.silentReason ?? '没有值得表达的内容' };
  }
  let chosen: IdeaCandidate | null = null;
  let bestScore = -1;
  let rejectionReason = '';
  for (const candidate of result.candidates) {
    try {
      ctx.chatMemory.assertNoLeak(
        `${candidate.topic}\n${candidate.motivation}\n${candidate.sourceEvidence}`,
        '选题',
      );
    } catch (error) {
      rejectionReason = error instanceof Error ? error.message : '候选主题疑似包含聊天隐私';
      ctx.deps.store.appendAudit({
        at: iso(ctx),
        actor: 'agent',
        action: 'idea_privacy_blocked',
        taskId: null,
        previousState: null,
        nextState: null,
        reason: rejectionReason,
        metadata: { sourceType: candidate.sourceType },
      });
      continue;
    }
    const evaluation = ctx.decision.evaluateCandidate(candidate, context);
    const score = evaluation.decision.allowed ? ctx.decision.computeScore(candidate.scores, evaluation.duplicateSimilarity) : -1;
    if (evaluation.decision.allowed && score > bestScore) {
      chosen = candidate;
      bestScore = score;
    } else if (!evaluation.decision.allowed) {
      rejectionReason = evaluation.decision.reason;
    }
  }
  if (chosen === null) {
    ctx.deps.store.appendAudit({
      at: iso(ctx),
      actor: 'agent',
      action: 'idea_rejected',
      taskId: null,
      previousState: null,
      nextState: null,
      reason: rejectionReason || '候选想法未通过决策规则',
      // 不把候选 topic 原文写进审计：其中可能包含刚被隐私门禁拦下的内容。
      metadata: { candidateCount: result.candidates.length },
    });
    return { task: null, idea: null, silent: true, reason: rejectionReason || '候选想法未通过决策规则' };
  }
  assertActive(ctx);
  const taskId = newId('task');
  const task = ctx.deps.store.runInTransaction(() => {
    ctx.deps.store.createTask(taskId, 'PUBLIC');
    const idea: IdeaCandidate = {
      ...chosen,
      sourceType: input.sourceType === undefined ? chosen.sourceType : assertKnownSourceType(input.sourceType),
      sourceEvidence: input.sourceEvidence ?? chosen.sourceEvidence,
      motivation: input.motivation ?? chosen.motivation,
    };
    ctx.deps.store.insertIdea({
      ideaId: idea.ideaId,
      taskId,
      topic: idea.topic,
      motivation: idea.motivation,
      sourceType: idea.sourceType,
      sourceEvidence: idea.sourceEvidence,
      noveltyScore: idea.scores.novelty,
      personaScore: idea.scores.persona,
      relevanceScore: idea.scores.relevance,
      riskFlags: idea.riskFlags,
      createdAt: idea.createdAt,
    });
    ctx.deps.store.updateTaskFields(taskId, { ideaId: idea.ideaId });
    ctx.deps.store.appendAudit({
      at: iso(ctx),
      actor: 'agent',
      action: 'idea_created',
      taskId,
      previousState: null,
      nextState: 'IDEA_CREATED',
      reason: '候选想法通过决策规则',
      metadata: { topic: idea.topic, score: bestScore },
    });
    return ctx.deps.store.requireTask(taskId);
  });
  return { task, idea: chosen, silent: false, reason: '已创建候选想法' };
}
