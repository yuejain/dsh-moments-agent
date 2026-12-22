import type { Logger, WeChatAgentAdapter } from '../../adapters/types.js';
import type { ChatMemoryConfig } from '../../config.js';
import type { MomentsStore } from '../../storage/store.js';
import { ChatPrivacyGuard } from '../guard.js';
import { ImpressionBuilder } from '../impression-builder.js';
import type { ChatMemoryService } from '../service.js';
import type { ChatMemoryServiceDeps } from './contracts.js';
import { leakContext } from './privacy.js';

export class ChatMemoryContext {
  readonly store: MomentsStore;
  readonly config: () => ChatMemoryConfig;
  readonly wechat: () => WeChatAgentAdapter | null;
  readonly logger: Logger;
  readonly clock: () => Date;
  readonly builder: ImpressionBuilder;
  readonly guard: ChatPrivacyGuard;

  constructor(readonly api: ChatMemoryService,
    deps: ChatMemoryServiceDeps) {
    this.store = deps.store;
    this.config = deps.config;
    this.wechat = deps.wechat;
    this.logger = deps.logger;
    this.clock = deps.clock ?? (() => new Date());
    this.builder = new ImpressionBuilder(deps.llm, deps.logger);
    this.guard = new ChatPrivacyGuard(() => leakContext(this));
  }
}
