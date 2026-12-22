import type { MomentsConfig } from '../config.js';
import type { MomentState, PublishAttemptState } from '../domain/types.js';

export interface HumanizeControlState {
  readonly killSwitch: boolean;
  readonly paused: boolean;
}

export interface HumanizeDesktopState {
  readonly ok: boolean;
  readonly allowPublish: boolean;
  readonly wechatInstalled: boolean;
  readonly wechatReady: boolean;
  readonly accountId: string | null;
}

/** 候选：只包含调度器从数据库读取的最小快照，不含正文全文以外的敏感信息。 */
export interface HumanizeCandidate {
  readonly taskId: string;
  readonly state: MomentState;
  readonly contentHash: string;
  readonly accountId: string;
  readonly approvalId: string | null;
  readonly approvalStatus: string | null;
  readonly approvalExpiresAt: string | null;
  readonly approvalContentHash: string | null;
  /** 仅用于相似度去重；不写入日志/审计。 */
  readonly text: string;
  /** 本调度器已自动尝试失败的次数（不是历史发布尝试总数）。 */
  readonly attempts: number;
  readonly lastAttemptAt: string | null;
  readonly lastAttemptState: PublishAttemptState | null;
}

export interface HumanizeAppliedPolicy {
  readonly publishMode: string;
  readonly delaySeconds: readonly [number, number];
  readonly activeHours: readonly [string, string];
  readonly minIntervalSeconds: number;
  readonly jitterSeconds: number;
  readonly maxPublishAttempts: number;
  readonly backoffSeconds: readonly [number, number];
  readonly dailyLimit: number;
  readonly timeZone: string;
}

export interface HumanizeBlockingReason {
  readonly code: string;
  readonly reason: string;
  readonly nextEligibleAt: string | null;
}

export interface HumanizeEvaluationInput {
  readonly now: Date;
  readonly config: MomentsConfig;
  readonly env?: Readonly<Record<string, string | undefined>>;
  readonly control: HumanizeControlState;
  readonly desktop: HumanizeDesktopState | null;
  readonly candidate: HumanizeCandidate;
  readonly lastPublishedAt: string | null;
  readonly todayCount: number;
  readonly recentTexts: readonly string[];
  readonly publishedContentHashes: readonly string[];
  readonly random?: () => number;
}

export interface HumanizeEvaluation {
  readonly allowed: boolean;
  readonly code: string;
  readonly reason: string;
  readonly reasons: readonly HumanizeBlockingReason[];
  readonly codes: readonly string[];
  readonly taskId: string;
  /** 仅 allowed=true 时有意义：本次计划使用的随机延迟（秒）。 */
  readonly delaySeconds: number;
  readonly nextEligibleAt: string | null;
  readonly appliedPolicy: HumanizeAppliedPolicy;
}

export interface HumanizePlanSkipped {
  readonly taskId: string;
  readonly code: string;
  readonly reason: string;
  readonly nextEligibleAt: string | null;
}

export interface HumanizePlanInput {
  readonly now: Date;
  readonly config: MomentsConfig;
  readonly env?: Readonly<Record<string, string | undefined>>;
  readonly control: HumanizeControlState;
  readonly desktop: HumanizeDesktopState | null;
  readonly lastPublishedAt: string | null;
  readonly todayCount: number;
  readonly candidates: readonly HumanizeCandidate[];
  readonly recentTexts: readonly string[];
  readonly publishedContentHashes: readonly string[];
  readonly random?: () => number;
}

export interface HumanizePlan {
  readonly allowed: boolean;
  readonly taskId: string | null;
  readonly code: string;
  readonly reason: string;
  readonly delaySeconds: number;
  readonly nextEligibleAt: string | null;
  readonly evaluation: HumanizeEvaluation | null;
  readonly skipped: readonly HumanizePlanSkipped[];
}
