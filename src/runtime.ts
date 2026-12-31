/**
 * Moments 运行时：把领域服务、适配器和持久化组装成可被 DSH 工具调用的应用层。
 *
 * 该文件不导入任何 DSH 内部包，只依赖结构化接口；测试可以用 Mock 适配器
 * 完整驱动“选题 -> 文案 -> 审核 -> 审批 -> 准备 -> 发布 -> 核验”链路。
 */

import type { ImageFacade, Logger, OwnerMessage } from './adapters/types.js';
import type { ApprovalService } from './approval/approval-service.js';
import type { ContentReviewer } from './brain/content-reviewer.js';
import type { IdeaCandidate } from './brain/idea-generator.js';
import type { PersonaDocument } from './brain/persona.js';
import type { MomentsConfig } from './config.js';
import type {
  ApprovalRequestView,
  ChatMemoryAgentView,
  ChatMemorySettingsView,
  ChatMemoryView,
  ChatSyncResult,
  ImageTaskRecord,
  MediaAssetRecord,
  MemberImpressionRecord,
  PreviewPackage,
  TaskRecord,
} from './domain/types.js';
import type { HumanizeStatus, HumanizeTickResult } from './publishing/humanize-scheduler.js';
import type { Publisher } from './publishing/publisher.js';
import {
  automationView,
  scheduleView,
  updateAutomation,
  updateDesktopConnection,
  updatePublishMode,
  updateSchedule,
} from './runtime/automation.js';
import { autonomousCycle, controlAction } from './runtime/autonomy.js';
import { RuntimeContext } from './runtime/bootstrap.js';
import {
  deleteChatMemberImpression,
  purgeChatConversation,
  syncChatMemory,
  updateChatMemberImpression,
  updateChatMemorySettings,
} from './runtime/chat-memory.js';
import type { RuntimeDeps, RuntimeStatus } from './runtime/contracts.js';
import { assetBytes, composeAndReview, generateDraftWorkflow, reviewTask } from './runtime/draft-workflow.js';
import { composeDraft, reviewDraft } from './runtime/drafts.js';
import { withDraftCredentials } from './brain/text-credentials.js';
import { health, status, workspace } from './runtime/health.js';
import { createIdea } from './runtime/ideas.js';
import { importImage, scanImageImports, selectImages } from './runtime/image-imports.js';
import { generateImageTask } from './runtime/image-tasks.js';
import { start, stop, trackTool } from './runtime/lifecycle.js';
import { saveMemory } from './runtime/memory.js';
import { processOwnerMessages } from './runtime/owner-commands.js';
import { iso, resolveAccountId } from './runtime/policy.js';
import {
  environmentView,
  persona,
  personaView,
  updatePersona,
  updateWritingSkills,
  writingSkillsView,
} from './runtime/preferences.js';
import { decideApproval, publish, requestApproval, taskDetail } from './runtime/publishing.js';
import type { MomentsStore } from './storage/store.js';

export class MomentsRuntime {
  private readonly context: RuntimeContext;

  get control() { return this.context.control; }

  get approvalService() { return this.context.approvalService; }

  get publisher() { return this.context.publisher; }

  get humanizeScheduler() { return this.context.humanizeScheduler; }

  get decision() { return this.context.decision; }

  get thinking() { return this.context.thinking; }

  constructor(deps: RuntimeDeps) {
    this.context = new RuntimeContext(this, deps);
  }

  listMemories() { return this.context.deps.store.listMemories(undefined, 100); }

  saveMemory(input: { kind: string; key: string; value: string; }) {
    return saveMemory(this.context, input);
  }

  deleteMemory(memoryId: string): void { this.context.deps.store.deleteMemory(memoryId); }

  probeThinking(form: unknown) { return this.context.thinking.probe(form, this.context.abort.signal); }
  thinkingModels(form: unknown) { return this.context.thinking.models(form, this.context.abort.signal); }

  persona(): PersonaDocument {
    return persona(this.context);
  }

  writingSkillsView() {
    return writingSkillsView(this.context);
  }

  environmentView() {
    return environmentView(this.context);
  }

  updateWritingSkills(input: Record<string, unknown>): ReturnType<MomentsRuntime['writingSkillsView']> {
    return updateWritingSkills(this.context, input);
  }

  updatePersona(input: { soul: string; visualStyle: string; }): void {
    return updatePersona(this.context, input);
  }

  scheduleView() {
    return scheduleView(this.context);
  }

  automationView() {
    return automationView(this.context);
  }

  updateAutomation(input: Record<string, unknown>): ReturnType<MomentsRuntime['automationView']> {
    return updateAutomation(this.context, input);
  }

  publishModeView() {
    return { mode: this.context.deps.config.publishMode, requireApproval: this.context.deps.config.publishMode === 'APPROVAL_REQUIRED' };
  }

  desktopConnectionView() {
    const config = this.context.deps.config.desktopExecutor;
    return { enabled: config.enabled, baseUrl: config.baseUrl, tokenFile: config.tokenFile };
  }

  updateDesktopConnection(input: Record<string, unknown>) {
    return updateDesktopConnection(this.context, input);
  }

  updatePublishMode(input: Record<string, unknown>): ReturnType<MomentsRuntime['publishModeView']> {
    return updatePublishMode(this.context, input);
  }

  updateSchedule(input: Record<string, unknown>): ReturnType<MomentsRuntime['scheduleView']> {
    return updateSchedule(this.context, input);
  }

  /** 桌面直接核验优先；历史 Reader 部署可提供账号上下文。发表前仍会实时复核。 */
  resolveAccountId(): Promise<string | null> {
    return resolveAccountId(this.context);
  }

  health(): Promise<import('./domain/types.js').HealthSnapshot> {
    return health(this.context);
  }

  async workspace() {
    const snapshot = await workspace(this.context);
    return { ...snapshot, tasks: await this.listTaskSummaries() };
  }

  status(taskId?: string): Promise<RuntimeStatus> {
    return status(this.context, taskId);
  }

  getConfig(): MomentsConfig {
    return { ...this.context.deps.config, ...this.scheduleView() };
  }

  getLogger(): Logger {
    return this.context.deps.logger;
  }

  /**
   * 创建候选想法。若模型判断没有值得表达的内容，返回 silent=true，而不是硬造一条。
   */
  createIdea(input: {
    topic?: string;
    sourceType?: string;
    sourceEvidence?: string;
    motivation?: string;
  }): Promise<{ task: TaskRecord | null; idea: IdeaCandidate | null; silent: boolean; reason: string; }> {
    return createIdea(this.context, input);
  }

  composeDraft(taskId: string, options: { tone?: string; feedback?: string; } = {}): Promise<{
    task: TaskRecord;
    draftText: string;
    review: Awaited<ReturnType<ContentReviewer['review']>>;
  }> {
    return composeDraft(this.context, taskId, options);
  }

  reviewDraft(taskId: string): Promise<{
    task: TaskRecord;
    passed: boolean;
    notes: readonly string[];
    flags: readonly string[];
  }> {
    return reviewDraft(this.context, taskId);
  }

  generateImageTask(input: {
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
    return generateImageTask(this.context, input);
  }

  importImage(input: {
    taskId?: string;
    imageTaskId?: string;
    path?: string;
    base64?: string;
    mime?: string;
    license?: string;
    source?: MediaAssetRecord['source'];
  }): Promise<{ task: TaskRecord | null; asset: MediaAssetRecord; duplicate: boolean; review: Awaited<ReturnType<ImageFacade['reviewAsset']>>; }> {
    return importImage(this.context, input);
  }

  selectImages(taskId: string, assetIds: readonly string[]): Promise<{ task: TaskRecord; assets: readonly MediaAssetRecord[]; }> {
    return selectImages(this.context, taskId, assetIds);
  }

  async preview(taskId: string): Promise<PreviewPackage & { assetsCount: number; }> {
    const preview = this.context.deps.store.buildPreview(taskId);
    return { ...preview, assetsCount: preview.assets.length };
  }

  requestApproval(taskId: string): Promise<{
    approval: ReturnType<MomentsStore['requireApproval']>;
    request: ApprovalRequestView;
    delivered: boolean;
  }> {
    return requestApproval(this.context, taskId);
  }

  decideApproval(
    approvalId: string,
    action: 'approve' | 'reject',
    actor: 'wechat_owner' | 'manual_admin',
    reason?: string,
  ): ReturnType<ApprovalService['decide']> {
    return decideApproval(this.context, approvalId, action, actor, reason);
  }

  async prepareDesktop(taskId: string): Promise<ReturnType<Publisher['prepare']>> {
    return this.context.publisher.prepare(taskId, 'agent');
  }

  publish(taskId: string, approvalId?: string): Promise<ReturnType<Publisher['publish']>> {
    return publish(this.context, taskId, approvalId);
  }

  async verify(attemptId: string): Promise<ReturnType<Publisher['verify']>> {
    return this.context.publisher.verify(attemptId);
  }

  /**
   * 拟人化自动发送单次 tick（测试与调度器使用）。
   * 默认关闭时立即返回 disabled，不产生任何外部副作用。
   */
  async humanizeTick(): Promise<HumanizeTickResult> {
    return this.context.humanizeScheduler.tick();
  }

  /** 只读状态：配置、今日计数、下次可发时间、队列与最后错误。 */
  humanizeStatus(): HumanizeStatus {
    return this.context.humanizeScheduler.status();
  }

  resolveUncertain(attemptId: string, resolution: 'PUBLISHED' | 'FAILED', note: string): ReturnType<Publisher['resolveUncertain']> {
    return this.context.publisher.resolveUncertain(attemptId, resolution, 'owner', note);
  }

  async cancelTask(taskId: string, reason: string, actor: 'owner' | 'agent' | 'system' = 'agent'): Promise<TaskRecord> {
    this.context.deps.store.supersedePendingApprovals(taskId, iso(this.context));
    return this.context.publisher.cancelTask(taskId, actor, reason);
  }

  async history(limit = 20): Promise<{ published: ReturnType<MomentsStore['listPublished']>; ideas: ReturnType<MomentsStore['listIdeas']>; }> {
    return {
      published: this.context.deps.store.listPublished(limit),
      ideas: this.context.deps.store.listIdeas(limit),
    };
  }

  /** 管理客户端使用：任务列表摘要（含最新草稿、审批与尝试）。 */
  async listTaskSummaries(limit = 100): Promise<unknown[]> {
    const tasks = this.context.deps.store.listTasks(undefined, limit);
    return this.context.deps.store.taskSummaries(tasks);
  }

  /** 管理客户端使用：任务详情（含图片任务、草稿版本与审计）。 */
  taskDetail(taskId: string): Promise<Record<string, unknown>> {
    return taskDetail(this.context, taskId);
  }

  /**
   * 客户端“一键创作”：选题 -> 文案 -> 审核 -> 申请审批。
   * 只创建候选内容，绝不准备/发表。可能产生一次真实模型调用。
   */
  generateDraftWorkflow(input: {
    topic?: string;
    sourceType?: string;
    sourceEvidence?: string;
    motivation?: string;
    imagePrompt?: string;
  }): Promise<Record<string, unknown>> {
    return withDraftCredentials(() => generateDraftWorkflow(this.context, input));
  }

  composeAndReview(taskId: string, options: { tone?: string; feedback?: string; } = {}): Promise<Record<string, unknown>> {
    return composeAndReview(this.context, taskId, options);
  }

  /** 客户端：只审核（不重写）当前草稿。 */
  reviewTask(taskId: string): Promise<Record<string, unknown>> {
    return reviewTask(this.context, taskId);
  }

  /** 读取媒体素材原始字节（仅供本机管理客户端，需管理令牌）。 */
  assetBytes(assetId: string): Promise<{ bytes: Uint8Array; mime: string; asset: MediaAssetRecord; }> {
    return assetBytes(this.context, assetId);
  }

  personaView(): { soul: string; visualStyle: string; source: string; loadedAt: string; } {
    return personaView(this.context);
  }


  /** 所有者视图（含真实昵称），只允许本机管理令牌访问。 */
  chatMemoryView(): ChatMemoryView {
    return this.context.chatMemory.view();
  }

  /** Agent 视图：只有别名与摘要。 */
  agentChatMemoryView(): ChatMemoryAgentView {
    return this.context.chatMemory.agentView();
  }

  updateChatMemorySettings(input: Record<string, unknown>): ChatMemorySettingsView {
    return updateChatMemorySettings(this.context, input);
  }

  syncChatMemory(): Promise<ChatSyncResult> {
    return syncChatMemory(this.context);
  }

  updateChatMemberImpression(
    impressionId: string,
    input: Record<string, unknown>,
    actor: 'owner' | 'agent' = 'owner',
  ): MemberImpressionRecord {
    return updateChatMemberImpression(this.context, impressionId, input, actor);
  }

  deleteChatMemberImpression(impressionId: string): void {
    return deleteChatMemberImpression(this.context, impressionId);
  }

  purgeChatConversation(conversationKey: string): { messages: number; members: number; } {
    return purgeChatConversation(this.context, conversationKey);
  }

  controlAction(action: 'pause' | 'resume' | 'kill' | 'unkill', reason: string, actor = 'owner'): void {
    return controlAction(this.context, action, reason, actor);
  }

  autonomousCycle(): Promise<{ created: boolean; reason: string; taskId?: string; }> {
    return withDraftCredentials(() => autonomousCycle(this.context));
  }


  /** 处理一批消息（测试可直接调用）；返回处理摘要。 */
  processOwnerMessages(messages: readonly OwnerMessage[]): Promise<{ handled: number; ignored: number; }> {
    return processOwnerMessages(this.context, messages);
  }

  /** 启动后台轮询与调度；所有 timer 由调用方提供的 disposer 回收。 */
  start(): { stop: () => void; } {
    return start(this.context);
  }

  stop(): void {
    return stop(this.context);
  }

  async drain(): Promise<void> { await Promise.allSettled([...this.context.pending]); }

  trackTool<T>(operation: () => Promise<T>): Promise<T> {
    return trackTool<T>(this.context, operation);
  }

  /** 目录名必须是显式图片任务 ID；只处理仍在等待用户的任务。 */
  scanImageImports(): Promise<number> {
    return scanImageImports(this.context);
  }

  /** 测试/管理页使用：上次自主循环时间。 */
  get lastAutonomous(): string | null {
    return this.context.lastAutonomousAt;
  }

  /** 所有者命令处理游标（诊断用）。 */
  get commandCursor(): string {
    return this.context.lastCommandAt;
  }
}

export type { RuntimeDeps, RuntimeStatus } from './runtime/contracts.js';
