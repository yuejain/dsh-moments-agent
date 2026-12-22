import type {
  DesktopExecutor,
  ImageFacade,
  LlmClient,
  Logger,
  OwnerChannel,
  WeChatAgentAdapter,
} from '../adapters/types.js';
import type { MomentsConfig } from '../config.js';
import type { ImageTaskRecord, PublishAttemptRecord, PublishMode, TaskRecord } from '../domain/types.js';
import type { HumanizeStatus } from '../publishing/humanize-scheduler.js';
import type { MomentsStore } from '../storage/store.js';

export interface RuntimeDeps {
  readonly config: MomentsConfig;
  readonly store: MomentsStore;
  readonly dataDir: string;
  readonly packageRoot: string;
  readonly logger: Logger;
  readonly llm: LlmClient;
  readonly ownerChannel: OwnerChannel;
  readonly wechat: WeChatAgentAdapter | null;
  readonly desktop: DesktopExecutor;
  readonly image: ImageFacade;
  readonly clock?: () => Date;
  readonly env?: Readonly<Record<string, string | undefined>>;
  readonly version: string;
  readonly dshVersion?: string | null;
}

export interface RuntimeStatus {
  readonly control: {
    killSwitch: boolean;
    paused: boolean;
    pauseReason: string;
    publishMode: PublishMode;
    effectivePublishMode: PublishMode;
    scheduleEnabled: boolean;
    ownerChannel: string;
  };
  readonly accountId: string | null;
  readonly task: TaskRecord | null;
  readonly attempts: readonly PublishAttemptRecord[];
  readonly approvals: readonly ReturnType<MomentsStore['listApprovalsForTask']>[number][];
  readonly imageTasks: readonly ImageTaskRecord[];
  readonly openTasks: readonly TaskRecord[];
  readonly pendingApprovals: readonly ReturnType<MomentsStore['listPendingApprovals']>[number][];
  readonly counts: Record<string, number>;
  /** 拟人化自动发送状态（只读；默认关闭时 enabled=false）。 */
  readonly humanize: HumanizeStatus;
}

export const MAX_COMMAND_MESSAGES_PER_POLL = 20;
