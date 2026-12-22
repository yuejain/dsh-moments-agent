import type { LlmClient, Logger, WeChatAgentAdapter } from '../../adapters/types.js';
import type { ChatMemoryConfig } from '../../config.js';
import type { MomentsStore } from '../../storage/store.js';

/** 泄漏门禁的全局消息池上限（跨会话最近入库的条数）。 */
export const GUARD_MESSAGE_LIMIT = 1000;

export interface ChatMemoryServiceDeps {
  readonly store: MomentsStore;
  /** 运行时读取，支持管理页热更新。 */
  readonly config: () => ChatMemoryConfig;
  readonly wechat: () => WeChatAgentAdapter | null;
  readonly llm: LlmClient;
  readonly logger: Logger;
  readonly clock?: () => Date;
}

export interface ChatSyncOptions {
  readonly force?: boolean;
  /** 文档契约字段：只同步指定会话；不传 = 全部白名单内会话。 */
  readonly conversationKeys?: readonly string[];
}
