/**
 * 插件配置。
 *
 * 安全原则：
 * - 所有本机 HTTP 适配器只允许 http + 127.0.0.1 / localhost，禁止把令牌发往局域网或公网；
 * - 默认 PREPARE_ONLY、默认不启用调度、默认不启用付费图像 API；
 * - 凭据优先从环境变量或受保护的令牌文件读取，配置对象只保存引用，不写入数据库。
 */

import { DEFAULTS, KNOWN_KEYS } from './config/defaults.js';
import type { MomentsConfig } from './config/types.js';
import {
  asRecord,
  assertLoopbackHttpUrl,
  bool,
  enumValue,
  field,
  hoursPair,
  int,
  invalid,
  num,
  secondsPair,
  text,
  timeOfDay,
} from './config/validation.js';
import { PUBLISH_MODES } from './domain/types.js';

/**
 * 把 patch config（未知来源的 JSON）解析成强类型配置。
 * 未识别字段保留在 extra 中，不静默丢弃。
 */
export function parseConfig(raw: unknown): MomentsConfig {
  const root = raw === undefined || raw === null ? {} : asRecord(raw, 'config');
  const llm = asRecord(root.llm ?? {}, 'config.llm');
  const wechat = asRecord(root.wechatAgent ?? {}, 'config.wechatAgent');
  const desktop = asRecord(root.desktopExecutor ?? {}, 'config.desktopExecutor');
  const images = asRecord(root.images ?? {}, 'config.images');
  const policy = asRecord(root.policy ?? {}, 'config.policy');
  const humanize = asRecord(policy.humanize ?? {}, 'config.policy.humanize');
  const scheduler = asRecord(root.scheduler ?? {}, 'config.scheduler');
  const admin = asRecord(root.adminServer ?? {}, 'config.adminServer');
  const workspace = asRecord(root.workspace ?? {}, 'config.workspace');
  const chatMemory = asRecord(field(root, 'chatMemory', 'chat_memory') ?? {}, 'config.chatMemory');

  const quietHoursRaw = policy.quietHours;
  let quietHours: readonly [string, string] = DEFAULTS.policy.quietHours;
  if (quietHoursRaw !== undefined) {
    if (!Array.isArray(quietHoursRaw) || quietHoursRaw.length !== 2) {
      throw invalid('config.policy.quietHours 必须是 [开始, 结束] 两个字符串');
    }
    quietHours = [
      timeOfDay(quietHoursRaw[0], '23:00', 'config.policy.quietHours[0]'),
      timeOfDay(quietHoursRaw[1], '08:00', 'config.policy.quietHours[1]'),
    ];
  }

  const providersRaw = images.providers;
  let providers = [...DEFAULTS.images.providers];
  if (providersRaw !== undefined) {
    if (!Array.isArray(providersRaw) || providersRaw.length === 0) {
      throw invalid('config.images.providers 必须是非空数组');
    }
    providers = providersRaw.map((item, index) => {
      if (typeof item !== 'string' || item.trim() === '') {
        throw invalid(`config.images.providers[${index}] 必须是非空字符串`);
      }
      return item.trim();
    });
  }

  const aspectRaw = images.allowedAspectRatios;
  let aspectRatios = [...DEFAULTS.images.allowedAspectRatios];
  if (aspectRaw !== undefined) {
    if (!Array.isArray(aspectRaw) || aspectRaw.length === 0) throw invalid('config.images.allowedAspectRatios 必须是非空数组');
    aspectRatios = aspectRaw.map((item, index) => {
      if (typeof item !== 'string' || !/^\d{1,2}:\d{1,2}$/.test(item)) {
        throw invalid(`config.images.allowedAspectRatios[${index}] 必须是 "宽:高" 格式`);
      }
      return item;
    });
  }

  const extra: Record<string, unknown> = {};
  for (const [key, value] of Object.entries(root)) {
    if (!KNOWN_KEYS.has(key)) extra[key] = value;
  }

  const conversationsRaw = field(chatMemory, 'conversations', 'conversations');
  let chatConversations = [...DEFAULTS.chatMemory.conversations];
  if (conversationsRaw !== undefined) {
    if (!Array.isArray(conversationsRaw)) {
      throw invalid('config.chatMemory.conversations 必须是字符串数组');
    }
    if (conversationsRaw.length > 50) throw invalid('config.chatMemory.conversations 最多 50 项');
    chatConversations = conversationsRaw.map((item, index) => {
      if (typeof item !== 'string' || item.trim() === '') {
        throw invalid(`config.chatMemory.conversations[${index}] 必须是非空字符串`);
      }
      if (item.trim().length > 120) throw invalid(`config.chatMemory.conversations[${index}] 过长（最多 120 字符）`);
      return item.trim();
    });
  }

  const config: MomentsConfig = {
    enabled: bool(root.enabled, DEFAULTS.enabled, 'config.enabled'),
    dataDir: text(root.dataDir, DEFAULTS.dataDir, 'config.dataDir', { maxLength: 260 }),
    publishMode: enumValue(root.publishMode, DEFAULTS.publishMode, 'config.publishMode', PUBLISH_MODES),
    killSwitch: bool(root.killSwitch, DEFAULTS.killSwitch, 'config.killSwitch'),
    scheduleEnabled: bool(root.scheduleEnabled, DEFAULTS.scheduleEnabled, 'config.scheduleEnabled'),
    ownerChannel: enumValue(root.ownerChannel, DEFAULTS.ownerChannel, 'config.ownerChannel', [
      'manual',
      'wechat',
      'both',
    ] as const),
    llm: {
      provider: text(llm.provider, DEFAULTS.llm.provider, 'config.llm.provider', { maxLength: 120 }),
      model: text(llm.model, DEFAULTS.llm.model, 'config.llm.model', { maxLength: 120 }),
      reasoningEffort: text(llm.reasoningEffort, DEFAULTS.llm.reasoningEffort, 'config.llm.reasoningEffort', {
        maxLength: 40,
      }),
      temperature: num(llm.temperature, DEFAULTS.llm.temperature, 'config.llm.temperature', 0, 2),
      maxTokens: num(llm.maxTokens, DEFAULTS.llm.maxTokens, 'config.llm.maxTokens', 256, 32768),
      timeoutMs: num(llm.timeoutMs, DEFAULTS.llm.timeoutMs, 'config.llm.timeoutMs', 5_000, 600_000),
    },
    wechatAgent: {
      enabled: bool(wechat.enabled, DEFAULTS.wechatAgent.enabled, 'config.wechatAgent.enabled'),
      readerBaseUrl: assertLoopbackHttpUrl(
        text(wechat.readerBaseUrl, DEFAULTS.wechatAgent.readerBaseUrl, 'config.wechatAgent.readerBaseUrl'),
        'config.wechatAgent.readerBaseUrl',
      ),
      hookBaseUrl: assertLoopbackHttpUrl(
        text(wechat.hookBaseUrl, DEFAULTS.wechatAgent.hookBaseUrl, 'config.wechatAgent.hookBaseUrl'),
        'config.wechatAgent.hookBaseUrl',
      ),
      readerConfigPath: optionalPath(wechat.readerConfigPath, 'config.wechatAgent.readerConfigPath'),
      readerTokenFile: optionalPath(wechat.readerTokenFile, 'config.wechatAgent.readerTokenFile'),
      hookTokenFile: optionalPath(wechat.hookTokenFile, 'config.wechatAgent.hookTokenFile'),
      account: text(wechat.account, DEFAULTS.wechatAgent.account, 'config.wechatAgent.account', {
        allowEmpty: true,
        maxLength: 200,
      }),
      ownerWxid: text(wechat.ownerWxid, DEFAULTS.wechatAgent.ownerWxid, 'config.wechatAgent.ownerWxid', {
        allowEmpty: true,
        maxLength: 200,
      }),
      pollIntervalMs: num(
        wechat.pollIntervalMs,
        DEFAULTS.wechatAgent.pollIntervalMs,
        'config.wechatAgent.pollIntervalMs',
        5_000,
        300_000,
      ),
      requestTimeoutMs: num(
        wechat.requestTimeoutMs,
        DEFAULTS.wechatAgent.requestTimeoutMs,
        'config.wechatAgent.requestTimeoutMs',
        1_000,
        60_000,
      ),
    },
    desktopExecutor: {
      enabled: bool(desktop.enabled, DEFAULTS.desktopExecutor.enabled, 'config.desktopExecutor.enabled'),
      baseUrl: assertLoopbackHttpUrl(
        text(desktop.baseUrl, DEFAULTS.desktopExecutor.baseUrl, 'config.desktopExecutor.baseUrl'),
        'config.desktopExecutor.baseUrl',
      ),
      tokenFile: optionalPath(desktop.tokenFile, 'config.desktopExecutor.tokenFile'),
      timeoutMs: num(desktop.timeoutMs, DEFAULTS.desktopExecutor.timeoutMs, 'config.desktopExecutor.timeoutMs', 5_000, 600_000),
    },
    images: {
      semanticReviewEnabled: bool(images.semanticReviewEnabled, DEFAULTS.images.semanticReviewEnabled, 'config.images.semanticReviewEnabled'),
      providers,
      officialApiEnabled: bool(images.officialApiEnabled, DEFAULTS.images.officialApiEnabled, 'config.images.officialApiEnabled'),
      allowNetworkSearch: bool(images.allowNetworkSearch, DEFAULTS.images.allowNetworkSearch, 'config.images.allowNetworkSearch'),
      maxFileBytes: num(images.maxFileBytes, DEFAULTS.images.maxFileBytes, 'config.images.maxFileBytes', 1024, 100 * 1024 * 1024),
      allowedAspectRatios: aspectRatios,
      assetDir: text(images.assetDir, DEFAULTS.images.assetDir, 'config.images.assetDir', { maxLength: 260 }),
    },
    policy: {
      dailyLimit: num(policy.dailyLimit, DEFAULTS.policy.dailyLimit, 'config.policy.dailyLimit', 0, 20),
      minIntervalMinutes: num(
        policy.minIntervalMinutes,
        DEFAULTS.policy.minIntervalMinutes,
        'config.policy.minIntervalMinutes',
        0,
        7 * 24 * 60,
      ),
      quietHours,
      requireApproval: bool(policy.requireApproval, DEFAULTS.policy.requireApproval, 'config.policy.requireApproval'),
      approvalTtlMinutes: num(
        policy.approvalTtlMinutes,
        DEFAULTS.policy.approvalTtlMinutes,
        'config.policy.approvalTtlMinutes',
        5,
        7 * 24 * 60,
      ),
      minScoreToPublish: num(
        policy.minScoreToPublish,
        DEFAULTS.policy.minScoreToPublish,
        'config.policy.minScoreToPublish',
        0,
        1,
      ),
      timeZone: text(policy.timeZone, DEFAULTS.policy.timeZone, 'config.policy.timeZone', { maxLength: 80 }),
      maxTextLength: num(policy.maxTextLength, DEFAULTS.policy.maxTextLength, 'config.policy.maxTextLength', 50, 5000),
      maxImages: num(policy.maxImages, DEFAULTS.policy.maxImages, 'config.policy.maxImages', 0, 9),
      humanize: {
        enabled: bool(field(humanize, 'enabled', 'enabled'), DEFAULTS.policy.humanize.enabled, 'config.policy.humanize.enabled'),
        delaySeconds: secondsPair(
          field(humanize, 'delaySeconds', 'delay_seconds'),
          DEFAULTS.policy.humanize.delaySeconds,
          'config.policy.humanize.delaySeconds',
          0,
          3600,
        ),
        activeHours: hoursPair(
          field(humanize, 'activeHours', 'active_hours'),
          DEFAULTS.policy.humanize.activeHours,
          'config.policy.humanize.activeHours',
        ),
        minIntervalSeconds: int(
          field(humanize, 'minIntervalSeconds', 'min_interval_seconds'),
          DEFAULTS.policy.humanize.minIntervalSeconds,
          'config.policy.humanize.minIntervalSeconds',
          0,
          7 * 24 * 3600,
        ),
        jitterSeconds: int(
          field(humanize, 'jitterSeconds', 'jitter_seconds'),
          DEFAULTS.policy.humanize.jitterSeconds,
          'config.policy.humanize.jitterSeconds',
          0,
          3600,
        ),
        maxPublishAttempts: int(
          field(humanize, 'maxPublishAttempts', 'max_publish_attempts'),
          DEFAULTS.policy.humanize.maxPublishAttempts,
          'config.policy.humanize.maxPublishAttempts',
          1,
          5,
        ),
        backoffSeconds: secondsPair(
          field(humanize, 'backoffSeconds', 'backoff_seconds'),
          DEFAULTS.policy.humanize.backoffSeconds,
          'config.policy.humanize.backoffSeconds',
          0,
          86400,
        ),
      },
    },
    scheduler: {
      tickSeconds: num(scheduler.tickSeconds, DEFAULTS.scheduler.tickSeconds, 'config.scheduler.tickSeconds', 15, 3600),
      ideaProbability: num(
        scheduler.ideaProbability,
        DEFAULTS.scheduler.ideaProbability,
        'config.scheduler.ideaProbability',
        0,
        1,
      ),
      jitterSeconds: num(scheduler.jitterSeconds, DEFAULTS.scheduler.jitterSeconds, 'config.scheduler.jitterSeconds', 0, 3600),
    },
    adminServer: {
      enabled: bool(admin.enabled, DEFAULTS.adminServer.enabled, 'config.adminServer.enabled'),
      port: num(admin.port, DEFAULTS.adminServer.port, 'config.adminServer.port', 1024, 65535),
      tokenFile: optionalPath(admin.tokenFile, 'config.adminServer.tokenFile'),
    },
    workspace: {
      personaFile: text(workspace.personaFile, DEFAULTS.workspace.personaFile, 'config.workspace.personaFile', { maxLength: 260 }),
      visualStyleFile: text(
        workspace.visualStyleFile,
        DEFAULTS.workspace.visualStyleFile,
        'config.workspace.visualStyleFile',
        { maxLength: 260 },
      ),
    },
    chatMemory: {
      enabled: bool(field(chatMemory, 'enabled', 'enabled'), DEFAULTS.chatMemory.enabled, 'config.chatMemory.enabled'),
      includePrivate: bool(
        field(chatMemory, 'includePrivate', 'include_private'),
        DEFAULTS.chatMemory.includePrivate,
        'config.chatMemory.includePrivate',
      ),
      conversations: chatConversations,
      syncIntervalMinutes: int(
        field(chatMemory, 'syncIntervalMinutes', 'sync_interval_minutes'),
        DEFAULTS.chatMemory.syncIntervalMinutes,
        'config.chatMemory.syncIntervalMinutes',
        5,
        24 * 60,
      ),
      maxMessagesPerConversation: int(
        field(chatMemory, 'maxMessagesPerConversation', 'max_messages_per_conversation'),
        DEFAULTS.chatMemory.maxMessagesPerConversation,
        'config.chatMemory.maxMessagesPerConversation',
        10,
        500,
      ),
      retentionDays: int(
        field(chatMemory, 'retentionDays', 'retention_days'),
        DEFAULTS.chatMemory.retentionDays,
        'config.chatMemory.retentionDays',
        1,
        180,
      ),
      impressionTtlDays: int(
        field(chatMemory, 'impressionTtlDays', 'impression_ttl_days'),
        DEFAULTS.chatMemory.impressionTtlDays,
        'config.chatMemory.impressionTtlDays',
        7,
        365,
      ),
      maxMembersPerConversation: int(
        field(chatMemory, 'maxMembersPerConversation', 'max_members_per_conversation'),
        DEFAULTS.chatMemory.maxMembersPerConversation,
        'config.chatMemory.maxMembersPerConversation',
        5,
        500,
      ),
      anonymizeInPrompts: bool(
        field(chatMemory, 'anonymizeInPrompts', 'anonymize_in_prompts'),
        DEFAULTS.chatMemory.anonymizeInPrompts,
        'config.chatMemory.anonymizeInPrompts',
      ),
      useLlmExtraction: bool(
        field(chatMemory, 'useLlmExtraction', 'use_llm_extraction'),
        DEFAULTS.chatMemory.useLlmExtraction,
        'config.chatMemory.useLlmExtraction',
      ),
    },
    extra,
  };

  if (config.policy.requireApproval === false && config.publishMode === 'APPROVAL_REQUIRED') {
    throw invalid('config.policy.requireApproval=false 与 publishMode=APPROVAL_REQUIRED 冲突');
  }
  if (config.publishMode === 'POLICY_AUTONOMOUS') config.policy.requireApproval = false;

  return config;
}

function optionalPath(value: unknown, path: string): string | null {
  if (value === undefined || value === null) return null;
  const result = text(value, '', path, { allowEmpty: false, maxLength: 1024 });
  return result;
}

/** 日志安全的配置摘要：绝不包含令牌、路径中的用户名等敏感值。 */
export function describeConfig(config: MomentsConfig): Record<string, unknown> {
  return {
    publishMode: config.publishMode,
    scheduleEnabled: config.scheduleEnabled,
    killSwitch: config.killSwitch,
    ownerChannel: config.ownerChannel,
    llm: { provider: config.llm.provider, model: config.llm.model },
    wechatAgent: {
      enabled: config.wechatAgent.enabled,
      readerBaseUrl: config.wechatAgent.readerBaseUrl,
      hookBaseUrl: config.wechatAgent.hookBaseUrl,
      ownerConfigured: config.wechatAgent.ownerWxid !== '',
      accountConfigured: config.wechatAgent.account !== '',
    },
    desktopExecutor: { enabled: config.desktopExecutor.enabled, baseUrl: config.desktopExecutor.baseUrl },
    images: { providers: config.images.providers, officialApiEnabled: config.images.officialApiEnabled },
    chatMemory: {
      enabled: config.chatMemory.enabled,
      includePrivate: config.chatMemory.includePrivate,
      conversations: config.chatMemory.conversations.length,
      syncIntervalMinutes: config.chatMemory.syncIntervalMinutes,
      retentionDays: config.chatMemory.retentionDays,
      impressionTtlDays: config.chatMemory.impressionTtlDays,
      anonymizeInPrompts: config.chatMemory.anonymizeInPrompts,
      useLlmExtraction: config.chatMemory.useLlmExtraction,
    },
    policy: {
      dailyLimit: config.policy.dailyLimit,
      minIntervalMinutes: config.policy.minIntervalMinutes,
      quietHours: config.policy.quietHours,
      requireApproval: config.policy.requireApproval,
      approvalTtlMinutes: config.policy.approvalTtlMinutes,
      minScoreToPublish: config.policy.minScoreToPublish,
      timeZone: config.policy.timeZone,
      humanize: {
        enabled: config.policy.humanize.enabled,
        delaySeconds: config.policy.humanize.delaySeconds,
        activeHours: config.policy.humanize.activeHours,
        minIntervalSeconds: config.policy.humanize.minIntervalSeconds,
        jitterSeconds: config.policy.humanize.jitterSeconds,
        maxPublishAttempts: config.policy.humanize.maxPublishAttempts,
        backoffSeconds: config.policy.humanize.backoffSeconds,
        dailyLimit: config.policy.dailyLimit,
      },
    },
  };
}

export type { AdminServerConfig, ChatMemoryConfig, DesktopExecutorConfig, HumanizeConfig, ImagesConfig, LlmConfig, MomentsConfig, PolicyConfig, SchedulerConfig, WeChatAgentConfig, WorkspaceConfig } from './config/types.js';
export { assertLoopbackHttpUrl } from './config/validation.js';
