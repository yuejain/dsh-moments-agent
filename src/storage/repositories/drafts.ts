import { computeContentHash, sha256Hex, stableStringify } from '../../domain/ids.js';
import { MomentsError } from '../../domain/result.js';
import { isTerminal } from '../../domain/state-machine.js';
import type { DraftRecord, DraftVersionRecord, IdeaRecord, PreviewPackage } from '../../domain/types.js';
import type { StoreContext } from './connection.js';
import { mapDraft, mapIdea, num, str } from './rows.js';
import { storeTimestamp } from './tasks.js';

export function insertIdea(ctx: StoreContext, idea: IdeaRecord): void {
  ctx.driver
    .prepare(
      `INSERT INTO ideas (idea_id, task_id, topic, motivation, source_type, source_evidence,
          novelty_score, persona_score, relevance_score, risk_flags, created_at)
         VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
    )
    .run(
      idea.ideaId,
      idea.taskId,
      idea.topic,
      idea.motivation,
      idea.sourceType,
      idea.sourceEvidence,
      idea.noveltyScore,
      idea.personaScore,
      idea.relevanceScore,
      JSON.stringify(idea.riskFlags),
      idea.createdAt,
    );
}

export function listIdeas(ctx: StoreContext, limit = 20): IdeaRecord[] {
  return ctx.driver
    .prepare('SELECT * FROM ideas ORDER BY created_at DESC LIMIT ?')
    .all(Math.min(Math.max(limit, 1), 200))
    .map(mapIdea);
}

/** 近期已发布文案，用于去重与重复度评分。 */
export function recentPublishedTexts(ctx: StoreContext, limit = 20): { text: string; publishedAt: string; }[] {
  return ctx.driver
    .prepare('SELECT text, published_at FROM published_posts ORDER BY published_at DESC LIMIT ?')
    .all(Math.min(Math.max(limit, 1), 100))
    .map((row) => ({ text: str(row, 'text'), publishedAt: str(row, 'published_at') }));
}

export function createDraft(ctx: StoreContext, draft: DraftRecord, contentHash: string): DraftRecord {
  return ctx.tx.run(() => {
    ctx.driver.prepare('UPDATE drafts SET is_current = 0 WHERE task_id = ? AND is_current = 1').run(draft.taskId);
    ctx.driver
      .prepare(
        `INSERT INTO drafts (draft_id, task_id, idea_id, version, text, tone, is_current, created_at, updated_at)
           VALUES (?, ?, ?, ?, ?, ?, 1, ?, ?)`,
      )
      .run(draft.draftId, draft.taskId, draft.ideaId, draft.version, draft.text, draft.tone, draft.createdAt, draft.updatedAt);
    ctx.driver
      .prepare('INSERT INTO draft_versions (draft_id, version, text, content_hash, created_at) VALUES (?, ?, ?, ?, ?)')
      .run(draft.draftId, draft.version, draft.text, contentHash, draft.createdAt);
    ctx.driver.prepare('UPDATE moment_tasks SET draft_id = ?, updated_at = ? WHERE task_id = ?').run(
      draft.draftId,
      draft.updatedAt,
      draft.taskId,
    );
    return ctx.api.requireDraft(draft.draftId);
  });
}

export function requireDraft(ctx: StoreContext, draftId: string): DraftRecord {
  const draft = ctx.api.getDraft(draftId);
  if (draft === undefined) throw new MomentsError('NOT_FOUND', `草稿不存在：${draftId}`);
  return draft;
}

export function getCurrentDraftForTask(ctx: StoreContext, taskId: string): DraftRecord | undefined {
  const row = ctx.driver.prepare('SELECT * FROM drafts WHERE task_id = ? AND is_current = 1').get(taskId);
  return row === undefined ? undefined : mapDraft(row);
}

export function requireCurrentDraft(ctx: StoreContext, taskId: string): DraftRecord {
  const draft = ctx.api.getCurrentDraftForTask(taskId);
  if (draft === undefined) throw new MomentsError('NOT_FOUND', `任务没有当前草稿：${taskId}`);
  return draft;
}

export function updateDraftText(ctx: StoreContext, draftId: string, text: string, contentHash: string, tone?: string): DraftRecord {
  return ctx.tx.run(() => {
    const draft = ctx.api.requireDraft(draftId);
    const version = draft.version + 1;
    const at = storeTimestamp(ctx);
    ctx.driver
      .prepare('UPDATE drafts SET version = ?, text = ?, tone = ?, updated_at = ? WHERE draft_id = ?')
      .run(version, text, tone ?? draft.tone, at, draftId);
    ctx.driver
      .prepare('INSERT INTO draft_versions (draft_id, version, text, content_hash, created_at) VALUES (?, ?, ?, ?, ?)')
      .run(draftId, version, text, contentHash, at);
    ctx.driver.prepare('UPDATE moment_tasks SET updated_at = ? WHERE task_id = ?').run(at, draft.taskId);
    return ctx.api.requireDraft(draftId);
  });
}

export function listDraftVersions(ctx: StoreContext, draftId: string): DraftVersionRecord[] {
  return ctx.driver
    .prepare('SELECT * FROM draft_versions WHERE draft_id = ? ORDER BY version')
    .all(draftId)
    .map((row) => ({
      draftId: str(row, 'draft_id'),
      version: num(row, 'version'),
      text: str(row, 'text'),
      contentHash: str(row, 'content_hash'),
      createdAt: str(row, 'created_at'),
    }));
}


/**
 * 生成预览包：文案 + 素材 + 当前哈希。审批与发布前都必须实时重算，避免旧快照。
 */
export function buildPreview(ctx: StoreContext, taskId: string): PreviewPackage {
  const task = ctx.api.requireTask(taskId);
  const draft = ctx.api.getCurrentDraftForTask(taskId);
  const assets = ctx.api.listTaskAssets(taskId);
  const assetHashes = assets.map((asset) => asset.sha256);
  const text = draft?.text ?? '';
  const contentHash = computeContentHash({
    text,
    assetHashes,
    visibility: task.visibility,
    accountId: task.accountId ?? '',
  });
  const approval = ctx.api.listApprovalsForTask(taskId).find((item) => item.status === 'approved') ?? null;
  const warnings: string[] = [];
  if (draft === undefined) warnings.push('草稿不存在');
  if (task.accountId === null) warnings.push('目标微信账号未确认');
  if (!isTerminal(task.state) && approval === null) warnings.push('尚未获得有效审批');
  return {
    taskId,
    state: task.state,
    text,
    visibility: task.visibility,
    accountId: task.accountId,
    contentHash,
    assetManifestHash: sha256Hex(stableStringify({ version: 1, assets: [...assetHashes].sort() })),
    assets,
    approvalRequired: true,
    approvalId: approval?.approvalId ?? null,
    warnings,
  };
}
