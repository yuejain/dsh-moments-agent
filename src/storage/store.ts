/**
 * 持久化仓储。所有写操作走事务；状态迁移只允许经由 transitionTask。
 */

import { mkdirSync } from 'node:fs';
import { readTaskSummaries } from './repositories/task-summaries.js';
import path from 'node:path';
import type {
  ApprovalRecord,
  ApprovalStatus,
  AuditEventRecord,
  ChatConversationRecord,
  ChatMessageRecord,
  DraftRecord,
  DraftVersionRecord,
  IdeaRecord,
  ImageReviewRecord,
  ImageReviewReport,
  ImageTaskRecord,
  MediaAssetRecord,
  MemberImpressionRecord,
  MomentState,
  PersonaMemoryRecord,
  PreviewPackage,
  PublishAttemptRecord,
  PublishAttemptState,
  PublishedPostRecord,
  PublishVerification,
  RiskFlag,
  TaskRecord,
  UserPreferenceRecord,
  Visibility,
} from '../domain/types.js';
import { loadSqliteDriver, migrate, type SqlDriver } from './database.js';
import {
  decideApproval,
  getApproval,
  insertApproval,
  listPendingApprovals,
  requireApproval,
  supersedePendingApprovals,
} from './repositories/approvals.js';
import {
  getAsset,
  getImageReview,
  getImageTask,
  insertAsset,
  insertImageTask,
  linkAssetToTask,
  listRecentAssets,
  listTaskAssets,
  replaceTaskAssets,
  requireAsset,
  requireImageTask,
  saveImageReview,
  updateImageTask,
} from './repositories/assets.js';
import { appendAudit, listAudit } from './repositories/audit.js';
import { TASK_STATES_OPEN } from './repositories/columns.js';
import { StoreContext } from './repositories/connection.js';
import {
  countChatMessages,
  deleteChatConversation,
  getChatConversation,
  insertChatMessages,
  listChatConversations,
  listChatMessages,
  listRecentChatMessages,
  markChatConversationSynced,
  requireChatConversation,
  upsertChatConversation,
} from './repositories/conversations.js';
import {
  buildPreview,
  createDraft,
  getCurrentDraftForTask,
  insertIdea,
  listDraftVersions,
  listIdeas,
  recentPublishedTexts,
  requireCurrentDraft,
  requireDraft,
  updateDraftText,
} from './repositories/drafts.js';
import {
  chatMemoryCounts,
  countMemberImpressions,
  getMemberImpression,
  listMemberImpressions,
  listTopMemberImpressions,
  purgeChatMemory,
  upsertMemberImpression,
} from './repositories/impressions.js';
import {
  claimOwnerCommand,
  getPreference,
  getSetting,
  listMemories,
  setPreference,
  setSetting,
  upsertMemory,
} from './repositories/preferences.js';
import {
  countPublishedSince,
  createAttempt,
  findAttemptByIdempotencyKey,
  getAttempt,
  getPublishedByAttempt,
  getPublishedByContentHash,
  insertPublished,
  listPublished,
  requireAttempt,
  updateAttempt,
} from './repositories/publishing.js';
import type {
  AuditFilter,
  ChatConversationInput,
  ChatMessageInput,
  CreateAttemptInput,
  MemberImpressionInput,
  TaskPatch,
  TransitionInput,
  TransitionResult,
} from './repositories/records.js';
import {
  mapApproval,
  mapAsset,
  mapAttempt,
  mapDraft,
  mapIdea,
  mapImageTask,
  mapTask,
  nstr,
  num,
} from './repositories/rows.js';
import {
  assertState,
  countTasksByState,
  createTask,
  listTasks,
  requireTask,
  storeTimestamp,
  transitionTask,
  updateTaskFields,
} from './repositories/tasks.js';

export class MomentsStore {
  private readonly context: StoreContext;

  get dbPath() { return this.context.dbPath; }

  private constructor(driver: SqlDriver, dbPath: string, now: () => Date) {
    this.context = new StoreContext(this, driver, dbPath, now);
  }

  static async open(dbPath: string, options: { now?: () => Date; } = {}): Promise<MomentsStore> {
    const now = options.now ?? (() => new Date());
    mkdirSync(path.dirname(dbPath), { recursive: true });
    const driver = await loadSqliteDriver(dbPath);
    migrate(driver, now);
    return new MomentsStore(driver, dbPath, now);
  }

  close(): void {
    this.context.driver.close();
  }

  /** 供需要跨仓储原子性的服务使用（例如审批决定 + 任务状态迁移）。 */
  runInTransaction<T>(fn: () => T): T {
    return this.context.tx.run(fn);
  }

  createTask(taskId: string, visibility: Visibility = 'PUBLIC'): TaskRecord {
    return createTask(this.context, taskId, visibility);
  }

  getTask(taskId: string): TaskRecord | undefined {
    const row = this.context.driver.prepare('SELECT * FROM moment_tasks WHERE task_id = ?').get(taskId);
    return row === undefined ? undefined : mapTask(row);
  }

  requireTask(taskId: string): TaskRecord {
    return requireTask(this.context, taskId);
  }

  taskSummaries(tasks: readonly TaskRecord[]) {
    return readTaskSummaries(this.context, tasks);
  }

  listTasks(states?: readonly MomentState[], limit = 50): TaskRecord[] {
    return listTasks(this.context, states, limit);
  }

  listOpenTasks(limit = 100): TaskRecord[] {
    return this.listTasks(TASK_STATES_OPEN, limit);
  }

  countTasksByState(): Record<string, number> {
    return countTasksByState(this.context);
  }

  /**
   * 唯一合法的状态迁移入口：读取当前状态 -> 校验 -> 写状态/字段 -> 写审计事件。
   * 使用事务 + 乐观并发保护（WHERE state = ?）避免并发重复迁移。
   */
  transitionTask(taskId: string, input: TransitionInput): TransitionResult {
    return transitionTask(this.context, taskId, input);
  }

  /** 仅更新非状态字段；不得用于状态迁移。 */
  updateTaskFields(taskId: string, patch: TaskPatch): TaskRecord {
    return updateTaskFields(this.context, taskId, patch);
  }

  insertIdea(idea: IdeaRecord): void {
    return insertIdea(this.context, idea);
  }

  getIdea(ideaId: string): IdeaRecord | undefined {
    const row = this.context.driver.prepare('SELECT * FROM ideas WHERE idea_id = ?').get(ideaId);
    return row === undefined ? undefined : mapIdea(row);
  }

  getIdeaByTask(taskId: string): IdeaRecord | undefined {
    const row = this.context.driver.prepare('SELECT * FROM ideas WHERE task_id = ?').get(taskId);
    return row === undefined ? undefined : mapIdea(row);
  }

  listIdeas(limit = 20): IdeaRecord[] {
    return listIdeas(this.context, limit);
  }

  /** 近期已发布文案，用于去重与重复度评分。 */
  recentPublishedTexts(limit = 20): { text: string; publishedAt: string; }[] {
    return recentPublishedTexts(this.context, limit);
  }

  createDraft(draft: DraftRecord, contentHash: string): DraftRecord {
    return createDraft(this.context, draft, contentHash);
  }

  getDraft(draftId: string): DraftRecord | undefined {
    const row = this.context.driver.prepare('SELECT * FROM drafts WHERE draft_id = ?').get(draftId);
    return row === undefined ? undefined : mapDraft(row);
  }

  requireDraft(draftId: string): DraftRecord {
    return requireDraft(this.context, draftId);
  }

  getCurrentDraftForTask(taskId: string): DraftRecord | undefined {
    return getCurrentDraftForTask(this.context, taskId);
  }

  requireCurrentDraft(taskId: string): DraftRecord {
    return requireCurrentDraft(this.context, taskId);
  }

  updateDraftText(draftId: string, text: string, contentHash: string, tone?: string): DraftRecord {
    return updateDraftText(this.context, draftId, text, contentHash, tone);
  }

  listDraftVersions(draftId: string): DraftVersionRecord[] {
    return listDraftVersions(this.context, draftId);
  }

  insertImageTask(task: ImageTaskRecord): void {
    return insertImageTask(this.context, task);
  }

  getImageTask(imageTaskId: string): ImageTaskRecord | undefined {
    return getImageTask(this.context, imageTaskId);
  }

  requireImageTask(imageTaskId: string): ImageTaskRecord {
    return requireImageTask(this.context, imageTaskId);
  }

  listImageTasksByTask(taskId: string): ImageTaskRecord[] {
    return this.context.driver
      .prepare('SELECT * FROM image_tasks WHERE task_id = ? ORDER BY created_at')
      .all(taskId)
      .map(mapImageTask);
  }

  updateImageTask(
    imageTaskId: string,
    patch: Partial<Pick<ImageTaskRecord, 'provider' | 'status' | 'requiresUserAction' | 'attempts' | 'lastError' | 'updatedAt'>>,
  ): ImageTaskRecord {
    return updateImageTask(this.context, imageTaskId, patch);
  }


  /** 按 SHA-256 去重插入；返回是否命中已有素材。 */
  insertAsset(asset: MediaAssetRecord): { asset: MediaAssetRecord; duplicate: boolean; } {
    return insertAsset(this.context, asset);
  }

  getAsset(assetId: string): MediaAssetRecord | undefined {
    return getAsset(this.context, assetId);
  }

  requireAsset(assetId: string): MediaAssetRecord {
    return requireAsset(this.context, assetId);
  }

  getAssetBySha(sha256: string): MediaAssetRecord | undefined {
    const row = this.context.driver.prepare('SELECT * FROM media_assets WHERE sha256 = ?').get(sha256);
    return row === undefined ? undefined : mapAsset(row);
  }

  linkAssetToTask(taskId: string, assetId: string, position: number): void {
    return linkAssetToTask(this.context, taskId, assetId, position);
  }

  replaceTaskAssets(taskId: string, assetIds: readonly string[]): void {
    return replaceTaskAssets(this.context, taskId, assetIds);
  }

  listTaskAssets(taskId: string): MediaAssetRecord[] {
    return listTaskAssets(this.context, taskId);
  }

  listRecentAssets(limit = 30): MediaAssetRecord[] {
    return listRecentAssets(this.context, limit);
  }

  saveImageReview(assetId: string, review: { passed: boolean; flags: readonly RiskFlag[]; report: ImageReviewReport; }, at = storeTimestamp(this.context)): void {
    return saveImageReview(this.context, assetId, review, at);
  }

  getImageReview(assetId: string): ImageReviewRecord | undefined {
    return getImageReview(this.context, assetId);
  }

  insertApproval(approval: ApprovalRecord): void {
    return insertApproval(this.context, approval);
  }

  getApproval(approvalId: string): ApprovalRecord | undefined {
    return getApproval(this.context, approvalId);
  }

  requireApproval(approvalId: string): ApprovalRecord {
    return requireApproval(this.context, approvalId);
  }

  listApprovalsForTask(taskId: string): ApprovalRecord[] {
    return this.context.driver
      .prepare('SELECT * FROM approvals WHERE task_id = ? ORDER BY created_at DESC')
      .all(taskId)
      .map(mapApproval);
  }

  listPendingApprovals(limit = 50): ApprovalRecord[] {
    return listPendingApprovals(this.context, limit);
  }

  /** CAS 更新审批状态；只有当前状态在 allowedFrom 中才成功。 */
  decideApproval(
    approvalId: string,
    next: ApprovalStatus,
    allowedFrom: readonly ApprovalStatus[],
    at = storeTimestamp(this.context),
  ): ApprovalRecord | undefined {
    return decideApproval(this.context, approvalId, next, allowedFrom, at);
  }

  supersedePendingApprovals(taskId: string, at = storeTimestamp(this.context)): number {
    return supersedePendingApprovals(this.context, taskId, at);
  }

  createAttempt(input: CreateAttemptInput): { attempt: PublishAttemptRecord; created: boolean; } {
    return createAttempt(this.context, input);
  }

  getAttempt(attemptId: string): PublishAttemptRecord | undefined {
    return getAttempt(this.context, attemptId);
  }

  requireAttempt(attemptId: string): PublishAttemptRecord {
    return requireAttempt(this.context, attemptId);
  }

  findAttemptByIdempotencyKey(idempotencyKey: string): PublishAttemptRecord | undefined {
    return findAttemptByIdempotencyKey(this.context, idempotencyKey);
  }

  listAttemptsForTask(taskId: string): PublishAttemptRecord[] {
    return this.context.driver
      .prepare('SELECT * FROM publish_attempts WHERE task_id = ? ORDER BY created_at')
      .all(taskId)
      .map(mapAttempt);
  }

  updateAttempt(
    attemptId: string,
    patch: {
      state?: PublishAttemptState;
      screenshotPath?: string | null;
      verification?: PublishVerification | null;
      errorCode?: string | null;
    },
  ): PublishAttemptRecord {
    return updateAttempt(this.context, attemptId, patch);
  }

  insertPublished(post: PublishedPostRecord): void {
    return insertPublished(this.context, post);
  }

  getPublishedByAttempt(attemptId: string): PublishedPostRecord | undefined {
    return getPublishedByAttempt(this.context, attemptId);
  }

  getPublishedByContentHash(contentHash: string): PublishedPostRecord | undefined {
    return getPublishedByContentHash(this.context, contentHash);
  }

  listPublished(limit = 20): PublishedPostRecord[] {
    return listPublished(this.context, limit);
  }

  countPublishedSince(isoThreshold: string): number {
    return countPublishedSince(this.context, isoThreshold);
  }

  latestPublishedAt(): string | null {
    const row = this.context.driver.prepare('SELECT MAX(published_at) AS at FROM published_posts').get();
    return row === undefined ? null : nstr(row, 'at');
  }

  getSetting(key: string): string | undefined {
    return getSetting(this.context, key);
  }

  /** 先持久化领取，再执行命令；崩溃后不重放。失败由所有者重新发送新消息。 */
  claimOwnerCommand(key: string): boolean {
    return claimOwnerCommand(this.context, key);
  }

  deleteMemory(memoryId: string): void {
    this.context.driver.prepare('DELETE FROM persona_memories WHERE memory_id = ?').run(memoryId);
  }

  setSetting(key: string, value: string): void {
    return setSetting(this.context, key, value);
  }

  getPreference(key: string): UserPreferenceRecord | undefined {
    return getPreference(this.context, key);
  }

  setPreference(key: string, value: string): void {
    return setPreference(this.context, key, value);
  }

  upsertMemory(kind: PersonaMemoryRecord['kind'], key: string, value: string): PersonaMemoryRecord {
    return upsertMemory(this.context, kind, key, value);
  }

  listMemories(kind?: PersonaMemoryRecord['kind'], limit = 50): PersonaMemoryRecord[] {
    return listMemories(this.context, kind, limit);
  }

  upsertChatConversation(input: ChatConversationInput): ChatConversationRecord {
    return upsertChatConversation(this.context, input);
  }

  listChatConversations(options: { enabledOnly?: boolean; } = {}): ChatConversationRecord[] {
    return listChatConversations(this.context, options);
  }

  getChatConversation(conversationKey: string): ChatConversationRecord | undefined {
    return getChatConversation(this.context, conversationKey);
  }

  requireChatConversation(conversationKey: string): ChatConversationRecord {
    return requireChatConversation(this.context, conversationKey);
  }

  markChatConversationSynced(conversationKey: string, lastSyncedAt: string, lastMessageAt: string | null): void {
    return markChatConversationSynced(this.context, conversationKey, lastSyncedAt, lastMessageAt);
  }

  deleteChatConversation(conversationKey: string): void {
    return deleteChatConversation(this.context, conversationKey);
  }

  /** 幂等入库；返回新增条数（重复 message_id 被忽略）。 */
  insertChatMessages(messages: readonly ChatMessageInput[]): number {
    return insertChatMessages(this.context, messages);
  }

  /** 最近消息在前；提炼时由调用方按时间升序重排。 */
  listChatMessages(conversationKey: string, limit = 500): ChatMessageRecord[] {
    return listChatMessages(this.context, conversationKey, limit);
  }

  /** 最近入库消息（跨会话，最多 2000 条），供泄漏门禁的统一上下文使用。 */
  listRecentChatMessages(limit = 1000): ChatMessageRecord[] {
    return listRecentChatMessages(this.context, limit);
  }

  countChatMessages(conversationKey?: string): number {
    return countChatMessages(this.context, conversationKey);
  }

  pruneChatMessages(expiredBefore: string): number {
    return this.context.driver.prepare('DELETE FROM chat_messages WHERE expires_at < ?').run(expiredBefore).changes;
  }

  deleteChatMessages(conversationKey: string): number {
    return this.context.driver.prepare('DELETE FROM chat_messages WHERE conversation_key = ?').run(conversationKey).changes;
  }

  upsertMemberImpression(input: MemberImpressionInput): MemberImpressionRecord {
    return upsertMemberImpression(this.context, input);
  }

  getMemberImpression(impressionId: string): MemberImpressionRecord | undefined {
    return getMemberImpression(this.context, impressionId);
  }

  listMemberImpressions(
    conversationKey?: string,
    limit = 200,
    options: { includeExpired?: boolean; nowIso?: string; } = {},
  ): MemberImpressionRecord[] {
    return listMemberImpressions(this.context, conversationKey, limit, options);
  }

  /** 按证据条数取头部成员，用于匿名提示词摘要。 */
  listTopMemberImpressions(nowIso: string, limit = 8): MemberImpressionRecord[] {
    return listTopMemberImpressions(this.context, nowIso, limit);
  }

  deleteMemberImpression(impressionId: string): void {
    this.context.driver.prepare('DELETE FROM member_impressions WHERE impression_id = ?').run(impressionId);
  }

  deleteMemberImpressions(conversationKey: string): number {
    return this.context.driver.prepare('DELETE FROM member_impressions WHERE conversation_key = ?').run(conversationKey).changes;
  }

  countMemberImpressions(conversationKey?: string): number {
    return countMemberImpressions(this.context, conversationKey);
  }

  chatMemoryCounts(): { conversations: number; messages: number; members: number; } {
    return chatMemoryCounts(this.context);
  }

  purgeChatMemory(): void {
    return purgeChatMemory(this.context);
  }

  appendAudit(event: Omit<AuditEventRecord, 'eventId'>): AuditEventRecord {
    return appendAudit(this.context, event);
  }

  listAudit(filter: AuditFilter = {}): AuditEventRecord[] {
    return listAudit(this.context, filter);
  }


  /**
   * 生成预览包：文案 + 素材 + 当前哈希。审批与发布前都必须实时重算，避免旧快照。
   */
  buildPreview(taskId: string): PreviewPackage {
    return buildPreview(this.context, taskId);
  }

  countAssets(): number {
    const row = this.context.driver.prepare('SELECT COUNT(*) AS n FROM media_assets').get();
    return row === undefined ? 0 : num(row, 'n');
  }

  assertState(taskId: string, expected: readonly MomentState[]): TaskRecord {
    return assertState(this.context, taskId, expected);
  }
}

export type { AuditFilter, ChatConversationInput, ChatMessageInput, CreateAttemptInput, MemberImpressionInput, TaskPatch, TransitionInput, TransitionResult } from './repositories/records.js';
