import { writeDraft } from './drafts.js';
import type { IdeaCandidate } from '../brain/idea-generator.js';
import { newId } from '../domain/ids.js';
import type { RuntimeContext } from './bootstrap.js';
import { assertActive, decisionContext, iso, memoryTexts } from './policy.js';

export function controlAction(ctx: RuntimeContext, action: 'pause' | 'resume' | 'kill' | 'unkill', reason: string, actor = 'owner'): void {
  if (action === 'pause') ctx.control.setPaused(true, actor, reason);
  else if (action === 'resume') ctx.control.setPaused(false, actor, reason);
  else if (action === 'kill') ctx.control.setKillSwitch(true, actor, reason);
  else ctx.control.setKillSwitch(false, actor, reason);
}

export async function autonomousCycle(ctx: RuntimeContext): Promise<{ created: boolean; reason: string; taskId?: string; }> {
  if (ctx.autonomousRunning) return { created: false, reason: '自主创作循环正在运行' };
  ctx.autonomousRunning = true;
  try { return await runAutonomousCycle(ctx); }
  finally { ctx.autonomousRunning = false; }
}

export async function runAutonomousCycle(ctx: RuntimeContext): Promise<{ created: boolean; reason: string; taskId?: string; }> {
  if (ctx.stopped) return { created: false, reason: '运行时已停止' };
  if (!ctx.deps.config.enabled || !ctx.api.scheduleView().scheduleEnabled) {
    return { created: false, reason: '自主调度未启用' };
  }
  if (ctx.control.killSwitch || ctx.control.paused) return { created: false, reason: '系统暂停或 Kill Switch 生效' };
  const open = ctx.deps.store.listOpenTasks(20);
  if (open.length > 0) {
    return { created: false, reason: `仍有 ${open.length} 个未结束任务，暂不创建新内容` };
  }
  const context = await decisionContext(ctx);
  const canCreate = ctx.decision.canCreateNow(context);
  if (!canCreate.allowed) return { created: false, reason: canCreate.reason };
  ctx.lastAutonomousAt = iso(ctx);
  await ctx.chatMemory.maybeAutoSync().catch((error: unknown) => {
    ctx.deps.logger.warn('社交记忆自动同步失败，本次不使用聊天信号', {
      error: error instanceof Error ? error.message : 'unknown',
    });
  });
  const generated = await ctx.ideaGenerator.generate({
    savedOpinions: memoryTexts(ctx),
    recentTexts: context.recentTexts,
    chatSignals: ctx.chatMemory.ideaSignals(),
    count: 3,
  });
  if (generated.candidates.length === 0) {
    return { created: false, reason: generated.silentReason ?? '模型选择沉默' };
  }
  let chosen: IdeaCandidate | null = null;
  for (const candidate of generated.candidates) {
    try {
      ctx.chatMemory.assertNoLeak(`${candidate.topic}\n${candidate.motivation}\n${candidate.sourceEvidence}`, '选题');
    } catch (error) {
      ctx.deps.store.appendAudit({
        at: iso(ctx),
        actor: 'scheduler',
        action: 'idea_privacy_blocked',
        taskId: null,
        previousState: null,
        nextState: null,
        reason: error instanceof Error ? error.message : '候选主题疑似包含聊天隐私',
        metadata: { sourceType: candidate.sourceType },
      });
      continue;
    }
    const evaluation = ctx.decision.evaluateCandidate(candidate, context);
    if (evaluation.decision.allowed) {
      chosen = candidate;
      break;
    }
  }
  if (chosen === null) return { created: false, reason: '候选主题未通过决策规则' };
  assertActive(ctx);
  const taskId = newId('task');
  ctx.deps.store.createTask(taskId, 'PUBLIC');
  ctx.deps.store.insertIdea({
    ideaId: chosen.ideaId,
    taskId,
    topic: chosen.topic,
    motivation: chosen.motivation,
    sourceType: chosen.sourceType,
    sourceEvidence: chosen.sourceEvidence,
    noveltyScore: chosen.scores.novelty,
    personaScore: chosen.scores.persona,
    relevanceScore: chosen.scores.relevance,
    riskFlags: chosen.riskFlags,
    createdAt: chosen.createdAt,
  });
  ctx.deps.store.updateTaskFields(taskId, { ideaId: chosen.ideaId });
  try {
    await writeDraft(ctx, taskId);
    const reviewed = await ctx.api.reviewDraft(taskId);
    if (!reviewed.passed) {
      return { created: false, reason: `草稿审核未通过：${reviewed.notes[0] ?? ''}` };
    }
    const mode = ctx.deps.config.publishMode;
    if (mode === 'APPROVAL_REQUIRED') {
      await ctx.api.requestApproval(taskId);
      return { created: true, reason: '已创作并提交审批', taskId };
    }
    const reason = mode === 'PREPARE_ONLY' ? '草稿已审核通过，当前仅准备不发表' : '草稿已审核通过，尚未发表';
    return { created: true, reason, taskId };
  } catch (error) {
    ctx.deps.store.appendAudit({
      at: iso(ctx),
      actor: 'scheduler',
      action: 'autonomous_cycle_failed',
      taskId,
      previousState: null,
      nextState: null,
      reason: error instanceof Error ? error.message : 'unknown',
      metadata: {},
    });
    return { created: false, reason: error instanceof Error ? error.message : '自主创作失败' };
  }
}
