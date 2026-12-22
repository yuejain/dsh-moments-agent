import type { PublishMode } from '../domain/types.js';

export interface LlmConfig {
  provider: string;
  model: string;
  reasoningEffort: string;
  temperature: number;
  maxTokens: number;
  timeoutMs: number;
}

export interface WeChatAgentConfig {
  enabled: boolean;
  readerBaseUrl: string;
  hookBaseUrl: string;
  readerConfigPath: string | null;
  readerTokenFile: string | null;
  hookTokenFile: string | null;
  account: string;
  ownerWxid: string;
  pollIntervalMs: number;
  requestTimeoutMs: number;
}

export interface DesktopExecutorConfig {
  enabled: boolean;
  baseUrl: string;
  tokenFile: string | null;
  timeoutMs: number;
}

export interface ImagesConfig {
  semanticReviewEnabled: boolean;
  providers: string[];
  officialApiEnabled: boolean;
  allowNetworkSearch: boolean;
  maxFileBytes: number;
  allowedAspectRatios: string[];
  assetDir: string;
}

/**
 * 拟人化自动发送配置。
 *
 * 默认关闭：只有 owner 显式写 `policy.humanize.enabled=true`，且发布模式为
 * APPROVAL_REQUIRED（或部署级显式放开的 POLICY_AUTONOMOUS）时才会生效。
 * 该能力只处理“已批准且审批仍有效”的内容：不会自动批准、不会绕过内容哈希、
 * 不会重试 UNCERTAIN，也不会改变账号/可见范围。
 */
export interface HumanizeConfig {
  /** 拟人化自动发送总开关；默认 false。 */
  enabled: boolean;
  /** 发布延迟随机区间（秒）：从“可发送”到真正执行之间的等待。 */
  delaySeconds: readonly [number, number];
  /** 活跃时段（配置时区本地 HH:mm，左闭右开）；时段外绝不自动发送。 */
  activeHours: readonly [string, string];
  /** 与上一条已发布内容的最小间隔（秒）；实际生效值取它与 policy.minIntervalMinutes 的较大者。 */
  minIntervalSeconds: number;
  /** 间隔/延迟的随机抖动上限（秒），用确定性抖动避免重启后重复随机。 */
  jitterSeconds: number;
  /** 单条内容最多自动尝试次数（含准备失败）；达到后转人工，不再重复点击。 */
  maxPublishAttempts: number;
  /** 失败重试的指数退避区间（秒）：base*2^(n-1)，且不超过上限。 */
  backoffSeconds: readonly [number, number];
}

export interface PolicyConfig {
  dailyLimit: number;
  minIntervalMinutes: number;
  quietHours: readonly [string, string];
  requireApproval: boolean;
  approvalTtlMinutes: number;
  minScoreToPublish: number;
  timeZone: string;
  maxTextLength: number;
  maxImages: number;
  humanize: HumanizeConfig;
}

export interface SchedulerConfig {
  tickSeconds: number;
  ideaProbability: number;
  jitterSeconds: number;
}

export interface AdminServerConfig {
  enabled: boolean;
  port: number;
  tokenFile: string | null;
}

export interface WorkspaceConfig {
  personaFile: string;
  visualStyleFile: string;
}

/**
 * 社交记忆：只读 WeChatAgent 白名单内的群聊/私聊，提炼人物印象供朋友圈弱参考。
 *
 * 默认关闭。开启后依然只使用上游已经允许的会话；私聊需要单独显式开启。
 * 提示词只使用别名（群友A / 对方），真实昵称只存本地并只在管理页展示。
 */
export interface ChatMemoryConfig {
  enabled: boolean;
  includePrivate: boolean;
  /** 会话名或 conversationKey；空数组表示上游白名单内的全部会话。 */
  conversations: string[];
  syncIntervalMinutes: number;
  maxMessagesPerConversation: number;
  retentionDays: number;
  impressionTtlDays: number;
  maxMembersPerConversation: number;
  anonymizeInPrompts: boolean;
  useLlmExtraction: boolean;
}

export interface MomentsConfig {
  enabled: boolean;
  dataDir: string;
  publishMode: PublishMode;
  killSwitch: boolean;
  scheduleEnabled: boolean;
  ownerChannel: 'manual' | 'wechat' | 'both';
  llm: LlmConfig;
  wechatAgent: WeChatAgentConfig;
  desktopExecutor: DesktopExecutorConfig;
  images: ImagesConfig;
  policy: PolicyConfig;
  scheduler: SchedulerConfig;
  adminServer: AdminServerConfig;
  workspace: WorkspaceConfig;
  chatMemory: ChatMemoryConfig;
  /** 未识别的配置字段原样保留，便于向前兼容与诊断。 */
  readonly extra: Readonly<Record<string, unknown>>;
}
