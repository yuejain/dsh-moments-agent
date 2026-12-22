/**
 * 发布执行器：准备 -> 审批核销 -> 点击发表 -> 核验。
 *
 * 关键安全性质：
 * - 默认 PREPARE_ONLY：不允许调用桌面执行器的发表端点；
 * - 发布前重新计算内容快照并与审批比对；
 * - 审批一次性核销；点击后任何无法确认的结果都进入 UNCERTAIN，禁止自动重试；
 * - 重复内容哈希直接拒绝（幂等键 + 已发布表双重保护）。
 */

import type { DesktopExecutor, Logger } from '../adapters/types.js';
import type { ApprovalService } from '../approval/approval-service.js';
import type { MomentsConfig } from '../config.js';
import type { PublishAttemptRecord, PublishVerification, TaskRecord } from '../domain/types.js';
import type { ControlState } from '../security/kill-switch.js';
import type { MomentsStore } from '../storage/store.js';
import { PublisherContext } from './publish/context.js';
import { exclusive } from './publish/guards.js';
import type { PrepareOutcome, PublishOutcome } from './publish/outcomes.js';
import { prepareExclusive } from './publish/prepare.js';
import { cancelTask, resolveUncertain, verify } from './publish/reconcile.js';
import { publishExclusive } from './publish/submit.js';

export class Publisher {
  private readonly context: PublisherContext;

  constructor(store: MomentsStore, approvalService: ApprovalService, desktop: DesktopExecutor, config: MomentsConfig, control: ControlState, logger: Logger, dataDir: string, clock: () => Date = () => new Date(), env: Readonly<Record<string, string | undefined>> = process.env) {
    this.context = new PublisherContext(this, store, approvalService, desktop, config, control, logger, dataDir, clock, env);
  }

  get isBusy(): boolean { return this.context.busy; }

  /** 准备朋友圈编辑界面；绝不点击发表。 */
  async prepare(taskId: string, actor = 'agent'): Promise<PrepareOutcome> {
    return exclusive(this.context, () => prepareExclusive(this.context, taskId, actor));
  }

  /**
   * 执行发表。必须先 prepare（状态 PREPARED）。
   * 任何“可能已经点击”的异常都进入 UNCERTAIN，绝不自动重试。
   */
  async publish(taskId: string, approvalId: string | null, actor = 'owner'): Promise<PublishOutcome> {
    return exclusive(this.context, () => publishExclusive(this.context, taskId, approvalId, actor));
  }

  /** 核验已点击的发布结果；只有确认成功才把 UNCERTAIN 收敛为 PUBLISHED。 */
  verify(attemptId: string): Promise<{ attempt: PublishAttemptRecord; verification: PublishVerification; task: TaskRecord; }> {
    return verify(this.context, attemptId);
  }

  /**
   * 人工核对 UNCERTAIN：仅允许管理面调用。
   * resolution=PUBLISHED 表示人工在微信朋友圈确认已发布；FAILED 表示确认未发布。
   */
  resolveUncertain(
    attemptId: string,
    resolution: 'PUBLISHED' | 'FAILED',
    actor: 'owner',
    note: string,
  ): { attempt: PublishAttemptRecord; task: TaskRecord; } {
    return resolveUncertain(this.context, attemptId, resolution, actor, note);
  }

  /** 取消任务：已点击的发表不可取消。 */
  cancelTask(taskId: string, actor: 'owner' | 'agent' | 'system', reason: string): Promise<TaskRecord> {
    return cancelTask(this.context, taskId, actor, reason);
  }
}

export { mapDesktopErrorCode, type PrepareOutcome, type PublishOutcome } from './publish/outcomes.js';
