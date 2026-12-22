import type { DesktopExecutor, Logger } from '../../adapters/types.js';
import type { ApprovalService } from '../../approval/approval-service.js';
import type { MomentsConfig } from '../../config.js';
import type { ControlState } from '../../security/kill-switch.js';
import type { MomentsStore } from '../../storage/store.js';
import { PublishPolicy } from '../publish-policy.js';
import type { Publisher } from '../publisher.js';

export class PublisherContext {
  readonly policy: PublishPolicy;
  busy = false;

  constructor(readonly api: Publisher,
    readonly store: MomentsStore,
    readonly approvalService: ApprovalService,
    readonly desktop: DesktopExecutor,
    readonly config: MomentsConfig,
    readonly control: ControlState,
    readonly logger: Logger,
    readonly dataDir: string,
    readonly clock: () => Date = () => new Date(),
    readonly env: Readonly<Record<string, string | undefined>> = process.env) {
    this.policy = new PublishPolicy(env);
  }
}
