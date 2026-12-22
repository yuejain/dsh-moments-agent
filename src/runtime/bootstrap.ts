import path from 'node:path';
import type { LlmClient } from '../adapters/types.js';
import { withVerifiedWechatAccount } from '../adapters/windows/verified-account.js';
import { ApprovalService } from '../approval/approval-service.js';
import { ContentComposer } from '../brain/content-composer.js';
import { ContentReviewer } from '../brain/content-reviewer.js';
import { DecisionEngine } from '../brain/decision-engine.js';
import { IdeaGenerator } from '../brain/idea-generator.js';
import { PersonaLoader, type PersonaDocument } from '../brain/persona.js';
import { ThinkingApi } from '../brain/thinking-api.js';
import { WritingSkillLibrary } from '../brain/writing-skills.js';
import { parseConfig } from '../config.js';
import type { PublishMode } from '../domain/types.js';
import { PUBLISH_MODES } from '../domain/types.js';
import { ChatMemoryService } from '../memory/service.js';
import { HumanizeScheduler } from '../publishing/humanize-scheduler.js';
import { Publisher } from '../publishing/publisher.js';
import type { MomentsRuntime } from '../runtime.js';
import { ControlState } from '../security/kill-switch.js';
import type { RuntimeDeps } from './contracts.js';

export class RuntimeContext {
  readonly control: ControlState;
  readonly approvalService: ApprovalService;
  readonly publisher: Publisher;
  readonly humanizeScheduler: HumanizeScheduler;
  readonly decision: DecisionEngine;
  readonly personaLoader: PersonaLoader;
  personaCache: PersonaDocument | null = null;
  readonly thinking: ThinkingApi;
  readonly ideaGenerator: IdeaGenerator;
  readonly composer: ContentComposer;
  readonly reviewer: ContentReviewer;
  commandTimerDisposer: (() => void) | null = null;
  scheduleTimerDisposer: (() => void) | null = null;
  humanizeTimerDisposer: (() => void) | null = null;
  readonly seenCommandIds = new Set<string>();
  lastCommandAt = '';
  lastAutonomousAt: string | null = null;
  readonly clock: () => Date;
  readonly env: Readonly<Record<string, string | undefined>>;
  stopped = false;
  autonomousRunning = false;
  commandRunning = false;
  importsRunning = false;
  readonly composingTasks = new Set<string>();
  readonly pending = new Set<Promise<void>>();
  readonly abort = new AbortController();
  readonly writingSkillLibrary: WritingSkillLibrary;
  readonly chatMemory: ChatMemoryService;
  desktopConnectionUpdating = false;

  constructor(readonly api: MomentsRuntime,
    readonly deps: RuntimeDeps) {
    this.writingSkillLibrary = new WritingSkillLibrary(deps.packageRoot, deps.logger);
    // Keep this object: HttpDesktopExecutor holds the same reference.
    const savedDesktop = deps.store.getSetting('desktop_connection');
    const desktop = parseConfig({
      ...deps.config, desktopExecutor: {
        ...deps.config.desktopExecutor, ...(savedDesktop ? JSON.parse(savedDesktop) : {}),
      }
    }).desktopExecutor;
    desktop.tokenFile = desktop.tokenFile === null
      ? path.join(deps.dataDir, 'desktop-token.txt')
      : path.resolve(deps.packageRoot, desktop.tokenFile);
    Object.assign(deps.config.desktopExecutor, desktop);
    const savedMode = deps.store.getSetting('publish_mode');
    if (savedMode && PUBLISH_MODES.includes(savedMode as PublishMode)) {
      deps.config.publishMode = savedMode as PublishMode;
      deps.config.policy.requireApproval = savedMode === 'APPROVAL_REQUIRED';
    }
    const savedPublishSchedule = deps.store.getSetting('publish_schedule_config');
    if (savedPublishSchedule) {
      const policy = JSON.parse(savedPublishSchedule) as Record<string, unknown>;
      deps.config.policy = parseConfig({ ...deps.config, policy: { ...deps.config.policy, ...policy } }).policy;
    }
    const savedChatMemory = deps.store.getSetting('chat_memory_config');
    if (savedChatMemory) {
      try {
        const chatMemory = JSON.parse(savedChatMemory) as Record<string, unknown>;
        deps.config.chatMemory = parseConfig({
          ...deps.config,
          chatMemory: { ...deps.config.chatMemory, ...chatMemory },
        }).chatMemory;
      } catch (error) {
        deps.logger.warn('已保存的社交记忆配置无效，使用配置默认值', {
          error: error instanceof Error ? error.message : 'unknown',
        });
      }
    }
    this.clock = deps.clock ?? (() => new Date());
    this.env = deps.env ?? process.env;
    this.thinking = new ThinkingApi(deps.store, this.env, deps.config.llm.timeoutMs, deps.config.llm.maxTokens);
    this.chatMemory = new ChatMemoryService({
      store: deps.store,
      config: () => this.deps.config.chatMemory,
      wechat: () => this.deps.wechat,
      llm: deps.llm,
      logger: deps.logger,
      clock: this.clock,
    });
    this.control = new ControlState(deps.store);
    this.decision = new DecisionEngine();
    this.approvalService = new ApprovalService(deps.store, deps.config, deps.logger, this.clock);
    const publishingDesktop = withVerifiedWechatAccount(deps.desktop, deps.config.wechatAgent.enabled ? deps.wechat : null);
    this.publisher = new Publisher(
      deps.store,
      this.approvalService,
      publishingDesktop,
      deps.config,
      this.control,
      deps.logger,
      deps.dataDir,
      this.clock,
      this.env,
    );
    this.humanizeScheduler = new HumanizeScheduler({
      config: deps.config,
      store: deps.store,
      control: this.control,
      publisher: this.publisher,
      desktop: publishingDesktop,
      ownerChannel: deps.ownerChannel,
      logger: deps.logger,
      clock: this.clock,
      env: this.env,
    });
    this.personaLoader = new PersonaLoader(
      deps.packageRoot,
      { soul: deps.config.workspace.personaFile, visualStyle: deps.config.workspace.visualStyleFile },
      deps.logger,
      this.clock,
    );
    const cancellableLlm: LlmClient = {
      checkCapabilities: () => deps.llm.checkCapabilities(),
      complete: (request) => {
        this.abort.signal.throwIfAborted();
        const signal = AbortSignal.any([this.abort.signal, ...(request.signal ? [request.signal] : [])]);
        const selected = this.thinking.selected();
        if (selected !== 'dsh' && (request.purpose === 'idea' || request.purpose === 'compose' ||
            (selected === 'local' && request.purpose === 'review'))) {
          return this.thinking.complete(selected, { ...request, signal });
        }
        return deps.llm.complete({ ...request, signal });
      },
    };
    this.ideaGenerator = new IdeaGenerator(
      cancellableLlm,
      () => this.api.persona(),
      deps.logger,
      {
        maxTextLength: deps.config.policy.maxTextLength,
        minScoreToPublish: deps.config.policy.minScoreToPublish,
      },
      this.clock,
    );
    this.composer = new ContentComposer(cancellableLlm, () => this.api.persona(), deps.logger, {
      maxTextLength: deps.config.policy.maxTextLength,
      writingInstructions: () => this.writingSkillLibrary.instructions(this.api.writingSkillsView().enabledIds),
    });
    this.reviewer = new ContentReviewer(this.decision, cancellableLlm, deps.logger, {
      useLlmReview: true,
      writingInstructions: () => this.thinking.selected() === 'local' ? '' :
        this.writingSkillLibrary.instructions(this.api.writingSkillsView().enabledIds),
    });
  }
}
