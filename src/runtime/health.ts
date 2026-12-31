import type { ImageProviderCapabilities, WechatClientStatus } from '../adapters/types.js';
import type { DecisionContext } from '../brain/decision-engine.js';
import type { AdapterHealth } from '../domain/types.js';
import { localModel, localTextInstalled } from '../brain/local-text.js';
import { effectivePublishMode } from '../publishing/publish-policy.js';
import type { RuntimeContext } from './bootstrap.js';
import type { RuntimeStatus } from './contracts.js';
import { decisionContext, iso, resolveAccountId } from './policy.js';

function desktopWechatConnection(desktop: AdapterHealth, session: WechatClientStatus | null): AdapterHealth {
  if (desktop.status !== 'ok') {
    return { status: desktop.status, message: desktop.message };
  }
  if (!session) return { status: 'unavailable', message: '桌面执行器未返回微信会话状态' };
  const details = {
    transport: 'desktop', running: session.running, loggedIn: session.loggedIn,
    interactive: session.interactive, locked: session.locked, supported: session.supported,
    accountIdentified: Boolean(session.accountId),
  };
  if (!session.running || !session.loggedIn) {
    return { status: 'degraded', message: session.running ? '微信等待登录' : '微信未运行', details };
  }
  if (session.locked || !session.interactive) {
    return { status: 'degraded', message: session.locked ? '已登录微信，桌面已锁定' : '已登录微信，桌面暂不可交互', details };
  }
  const notes = ['桌面执行器已连接，微信已登录、可交互'];
  if (!session.supported) notes.push('当前微信版本或执行模式尚未通过发表适配');
  if (!session.accountId) notes.push('桌面账号尚未核实');
  return { status: session.supported && session.accountId ? 'ok' : 'degraded', message: notes.join('。'), details };
}

function imageReadiness(capabilities: readonly ImageProviderCapabilities[]): AdapterHealth {
  const automatic = capabilities.filter(item => item.available && item.supportsGeneration && !item.requiresUserAction);
  const manual = capabilities.filter(item => item.available && item.requiresUserAction);
  const details = { capabilities };
  if (automatic.length) {
    return { status: 'ok', message: '可自动配图：' + automatic.map(item => item.provider === 'local_illustration' ? '本地插画' : item.provider).join('、'), details };
  }
  if (manual.length) {
    return { status: 'degraded', message: '需手动提供图片：' + manual.map(item => item.provider).join('、'), details };
  }
  return { status: 'unavailable', message: '当前没有可用的配图通道', details };
}

const pendingImages = new WeakMap<RuntimeContext, Promise<readonly ImageProviderCapabilities[]>>();

async function panelImages(ctx: RuntimeContext): Promise<AdapterHealth> {
  let pending = pendingImages.get(ctx);
  if (!pending) {
    pending = ctx.deps.image.listCapabilities().catch(() => []).finally(() => pendingImages.delete(ctx));
    pendingImages.set(ctx, pending);
  }
  // Only bound the UI wait. Generation still checks provider readiness before use.
  let timer: NodeJS.Timeout | undefined;
  try {
    const slow = new Promise<null>(resolve => { timer = setTimeout(() => resolve(null), 400); });
    const result = await Promise.race([pending, slow]);
    return result === null ? { status: 'degraded', message: '正在检测配图服务，稍后刷新可查看结果' }
      : imageReadiness(result);
  } finally { clearTimeout(timer); }
}

function desktopObservation(ctx: RuntimeContext) {
  return ctx.deps.config.desktopExecutor.enabled ? ctx.deps.desktop.status().catch(() => null) : Promise.resolve(null);
}

// One observation per panel request. Execution and publishing always recheck independently.
export async function workspace(ctx: RuntimeContext) {
  const desktop = desktopObservation(ctx);
  const [readiness, current] = await Promise.all([
    health(ctx, desktop), status(ctx, undefined, resolveAccountId(ctx, desktop)),
  ]);
  return { health: readiness, status: current };
}

export async function health(ctx: RuntimeContext, desktopStatus = desktopObservation(ctx)): Promise<import('../domain/types.js').HealthSnapshot> {
  const creative = ctx.thinking.creativeStatus();
  const [reviewHealth, images, desktopHealth, desktopSession, wechatHealth] = await Promise.all([
    ctx.thinking.selected() === 'local'
      ? localTextInstalled()
        ? { status: 'ok' as const, message: '本地文字创作与审核：' + localModel }
        : { status: 'unavailable' as const, message: '本地模型文件缺失，请重新安装或切换模型' }
      : ctx.deps.llm.checkCapabilities(),
    panelImages(ctx),
    ctx.deps.desktop.health().catch(() => null),
    desktopStatus,
    ctx.deps.wechat?.checkHealth().catch((): AdapterHealth => ({ status: 'unavailable', message: 'WeChatAgent 健康检查失败' }))
      ?? { status: 'not_configured' as const, message: '未启用 WeChatAgent 适配器' },
  ]);
  const llmHealth: AdapterHealth = !creative ? reviewHealth : {
    status: creative.configured ? reviewHealth.status : 'unavailable',
    message: creative.name + ' · ' + creative.model + (creative.configured ? '（已配置）' : '（缺少配置）') +
      '。文字审核使用 DSH。' + reviewHealth.message,
  };
  const desktop: AdapterHealth =
    desktopHealth === null
      ? { status: 'unavailable', message: '桌面执行器不可用' }
      : {
        status: !desktopHealth.ok ? 'unavailable' : !desktopHealth.wechatInstalled ? 'not_configured'
          : (desktopHealth.driver === 'geometry' ? desktopHealth.ocrAvailable &&
            (!desktopHealth.geometryRequireAdmin || desktopHealth.adminPrivilege) : desktopHealth.uiaAvailable) ? 'ok' : 'degraded',
        message: desktopHealth.message,
        details: {
          version: desktopHealth.version,
          wechatInstalled: desktopHealth.wechatInstalled,
          wechatVersion: desktopHealth.wechatVersion,
          uiaAvailable: desktopHealth.uiaAvailable,
          allowPublish: desktopHealth.allowPublish,
          mode: desktopHealth.mode,
          driver: desktopHealth.driver,
          ocrAvailable: desktopHealth.ocrAvailable,
          adminPrivilege: desktopHealth.adminPrivilege,
          geometryRequireAdmin: desktopHealth.geometryRequireAdmin,
          processDpiAwareness: desktopHealth.processDpiAwareness,
        },
      };
  const counts = ctx.deps.store.countTasksByState();
  counts.assets = ctx.deps.store.countAssets();
  const chatCounts = ctx.deps.store.chatMemoryCounts();
  const chatConversations = ctx.deps.store.listChatConversations({ enabledOnly: true });
  const lastChatSync = chatConversations
    .map((conversation) => conversation.lastSyncedAt)
    .filter((value): value is string => value !== null)
    .sort()
    .at(-1) ?? null;
  const chatMemory: AdapterHealth = {
    status: ctx.deps.config.chatMemory.enabled ? 'ok' : 'not_configured',
    message: ctx.deps.config.chatMemory.enabled
      ? `社交记忆已启用：${chatCounts.conversations} 个会话 / ${chatCounts.members} 条人物印象`
      : '社交记忆未启用（chatMemory.enabled=false）',
    details: {
      enabled: ctx.deps.config.chatMemory.enabled,
      includePrivate: ctx.deps.config.chatMemory.includePrivate,
      ...chatCounts,
      lastSyncedAt: lastChatSync,
    },
  };
  const okStatus =
    !ctx.control.killSwitch &&
    (llmHealth.status === 'ok' || llmHealth.status === 'degraded') &&
    images.status !== 'unavailable';
  return {
    ok: okStatus,
    plugin: 'dsh-moments-agent',
    version: ctx.deps.version,
    dshVersion: ctx.deps.dshVersion ?? null,
    database: 'ok',
    killSwitch: ctx.control.killSwitch,
    paused: ctx.control.paused,
    publishMode: ctx.deps.config.publishMode,
    scheduleEnabled: ctx.api.scheduleView().scheduleEnabled,
    wechatAgent: wechatHealth,
    wechatChannel: desktopWechatConnection(desktop, desktopSession),
    desktopExecutor: desktop,
    llm: llmHealth,
    images,
    chatMemory,
    counts,
    checkedAt: iso(ctx),
  };
}

export async function status(ctx: RuntimeContext, taskId?: string,
  account?: Promise<string | null>): Promise<RuntimeStatus> {
  const task = taskId === undefined ? null : ctx.deps.store.requireTask(taskId);
  return {
    control: {
      killSwitch: ctx.control.killSwitch,
      paused: ctx.control.paused,
      pauseReason: ctx.control.pauseReason,
      publishMode: ctx.deps.config.publishMode,
      effectivePublishMode: effectivePublishMode(ctx.deps.config, ctx.env),
      scheduleEnabled: ctx.api.scheduleView().scheduleEnabled,
      ownerChannel: ctx.deps.ownerChannel.name,
    },
    accountId: await (account ?? ctx.api.resolveAccountId()),
    task,
    attempts: task === null ? [] : ctx.deps.store.listAttemptsForTask(task.taskId),
    approvals: task === null ? [] : ctx.deps.store.listApprovalsForTask(task.taskId),
    imageTasks: task === null ? [] : ctx.deps.store.listImageTasksByTask(task.taskId),
    openTasks: ctx.deps.store.listOpenTasks(20),
    pendingApprovals: ctx.deps.store.listPendingApprovals(20),
    counts: ctx.deps.store.countTasksByState(),
    humanize: ctx.humanizeScheduler.status(),
  };
}

export async function contextFor(ctx: RuntimeContext): Promise<DecisionContext> {
  return decisionContext(ctx);
}
