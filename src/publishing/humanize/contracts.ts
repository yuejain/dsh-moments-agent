import type { DesktopExecutor, Logger, OwnerChannel } from '../../adapters/types.js';
import type { MomentsConfig } from '../../config.js';
import type { ControlState } from '../../security/kill-switch.js';
import type { MomentsStore } from '../../storage/store.js';
import type { Publisher } from '../publisher.js';

/** 设置表中的持久化键；不新增数据库迁移。 */
export const HUMANIZE_STATE_SETTING = 'humanize_state';

export type HumanizeAction =
  | 'disabled'
  | 'blocked'
  | 'busy'
  | 'idle'
  | 'scheduled'
  | 'waiting'
  | 'published'
  | 'failed'
  | 'uncertain';

export interface HumanizeTickResult {
  readonly acted: boolean;
  readonly action: HumanizeAction;
  readonly taskId: string | null;
  readonly code: string;
  readonly reason: string;
  readonly delaySeconds: number;
  readonly scheduledAt: string | null;
  readonly nextEligibleAt: string | null;
  readonly attempts: number;
  readonly maxAttempts: number;
  readonly uncertain: boolean;
}

export interface HumanizeQueueEntry {
  readonly taskId: string;
  readonly approvalId: string | null;
  readonly contentHash: string;
  scheduledAt: string;
  delaySeconds: number;
  readonly createdAt: string;
  attempts: number;
  exhausted: boolean;
  lastError: string | null;
  /** 本调度器上次失败的时间（使用运行时时钟，便于重启后继续指数退避）。 */
  lastFailureAt: string | null;
}

export interface HumanizeLastError {
  readonly at: string;
  readonly taskId: string;
  readonly code: string;
  readonly message: string;
}

export interface HumanizeLastAction {
  readonly at: string;
  readonly action: string;
  readonly taskId: string | null;
  readonly code: string;
  readonly reason: string;
}

export interface HumanizePersistedState {
  readonly version: 1;
  entries: HumanizeQueueEntry[];
  lastError: HumanizeLastError | null;
  lastAction: HumanizeLastAction | null;
}

export interface HumanizeQueueView {
  readonly taskId: string;
  readonly approvalId: string | null;
  readonly scheduledAt: string;
  readonly delaySeconds: number;
  readonly attempts: number;
  readonly exhausted: boolean;
  readonly lastError: string | null;
}

export interface HumanizeStatus {
  readonly enabled: boolean;
  readonly active: boolean;
  readonly publishMode: string;
  readonly effectivePublishMode: string;
  readonly config: {
    readonly delaySeconds: readonly [number, number];
    readonly activeHours: readonly [string, string];
    readonly minIntervalSeconds: number;
    readonly effectiveIntervalSeconds: number;
    readonly jitterSeconds: number;
    readonly maxPublishAttempts: number;
    readonly backoffSeconds: readonly [number, number];
    readonly dailyLimit: number;
    readonly timeZone: string;
    readonly quietHours: readonly [string, string];
  };
  readonly time: {
    readonly now: string;
    readonly localTime: string;
    readonly inActiveHours: boolean;
    readonly inQuietHours: boolean;
  };
  readonly today: { readonly published: number; readonly limit: number; readonly remaining: number; };
  readonly lastPublishedAt: string | null;
  readonly nextEligibleAt: string | null;
  readonly nextScheduledAt: string | null;
  readonly queue: readonly HumanizeQueueView[];
  readonly lastError: HumanizeLastError | null;
  readonly lastAction: HumanizeLastAction | null;
  readonly blockedReasons: readonly string[];
  readonly lastTick: HumanizeTickResult | null;
}

export interface HumanizeSchedulerDeps {
  readonly config: MomentsConfig;
  readonly store: MomentsStore;
  readonly control: ControlState;
  readonly publisher: Publisher;
  readonly desktop: DesktopExecutor;
  readonly ownerChannel: OwnerChannel;
  readonly logger: Logger;
  readonly clock: () => Date;
  readonly env?: Readonly<Record<string, string | undefined>>;
  readonly random?: () => number;
}

/** 这些阻塞原因需要所有者介入，调度器放弃当前条目而不是反复轮询。 */
export const NO_RETRY_CODES = new Set([
  'UNCERTAIN_REQUIRES_MANUAL_CHECK',
  'APPROVAL_REQUIRED',
  'APPROVAL_EXPIRED',
  'APPROVAL_CONSUMED',
  'APPROVAL_INVALID',
  'CONTENT_CHANGED',
  'ACCOUNT_MISMATCH',
  'DUPLICATE_CONTENT',
  'SIMILAR_CONTENT',
  'RETRY_LIMIT_REACHED',
  'PUBLISH_MODE_DISABLED',
  'KILL_SWITCH_ACTIVE',
  'PAUSED',
  'TASK_NOT_APPROVED',
  'DUPLICATE_PUBLISH',
]);

export const TERMINAL_TASK_STATES = new Set(['PUBLISHED', 'FAILED', 'CANCELLED', 'EXPIRED']);

export function defaultState(): HumanizePersistedState {
  return { version: 1, entries: [], lastError: null, lastAction: null };
}
