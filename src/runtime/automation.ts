import { HttpDesktopExecutor } from '../adapters/windows/desktop-client.js';
import { parseConfig, type MomentsConfig } from '../config.js';
import { MomentsError } from '../domain/result.js';
import type { PublishMode } from '../domain/types.js';
import { PUBLISH_MODES } from '../domain/types.js';
import type { MomentsRuntime } from '../runtime.js';
import type { RuntimeContext } from './bootstrap.js';
import { iso, runtimeNow } from './policy.js';

export function scheduleView(ctx: RuntimeContext) {
  const saved = ctx.deps.store.getSetting('schedule_config');
  if (saved) {
    const value = JSON.parse(saved) as Record<string, unknown>;
    const validated = parseConfig({ ...ctx.deps.config, ...value });
    return { scheduleEnabled: validated.scheduleEnabled, scheduler: validated.scheduler };
  }
  return { scheduleEnabled: ctx.deps.config.scheduleEnabled, scheduler: ctx.deps.config.scheduler };
}

export function automationView(ctx: RuntimeContext) {
  const policy = ctx.deps.config.policy;
  return {
    ...ctx.api.scheduleView(), policy: {
      dailyLimit: policy.dailyLimit, minIntervalMinutes: policy.minIntervalMinutes,
      quietHours: policy.quietHours, timeZone: policy.timeZone, humanize: { ...policy.humanize },
    }, status: ctx.api.humanizeStatus()
  };
}

export function updateAutomation(ctx: RuntimeContext, input: Record<string, unknown>): ReturnType<MomentsRuntime['automationView']> {
  if (ctx.publisher.isBusy) throw new MomentsError('CONFLICT', '正在执行桌面任务，请等待结束后保存调度');
  const checkKeys = (value: unknown, allowed: readonly string[], name: string): Record<string, unknown> => {
    if (value === null || typeof value !== 'object' || Array.isArray(value) ||
      Object.keys(value).some((key) => !allowed.includes(key))) {
      throw new MomentsError('INVALID_INPUT', `${name} 只允许修改指定的调度字段`);
    }
    return value as Record<string, unknown>;
  };
  checkKeys(input, ['scheduleEnabled', 'scheduler', 'policy'], '自主调度');
  const scheduler = checkKeys(input.scheduler === undefined ? {} : input.scheduler, ['tickSeconds', 'ideaProbability', 'jitterSeconds'], '创作调度');
  const policy = checkKeys(input.policy === undefined ? {} : input.policy, ['dailyLimit', 'minIntervalMinutes', 'quietHours', 'timeZone', 'humanize'], '发送策略');
  const humanize = checkKeys(policy.humanize === undefined ? {} : policy.humanize,
    ['enabled', 'delaySeconds', 'activeHours', 'minIntervalSeconds', 'jitterSeconds', 'maxPublishAttempts', 'backoffSeconds'], '自动发送');
  const current = ctx.api.getConfig();
  let validated: MomentsConfig;
  try {
    validated = parseConfig({
      ...current,
      scheduleEnabled: 'scheduleEnabled' in input ? input.scheduleEnabled : current.scheduleEnabled,
      scheduler: { ...current.scheduler, ...scheduler },
      policy: { ...current.policy, ...policy, humanize: { ...current.policy.humanize, ...humanize } },
    });
  } catch (error) {
    if (!(error instanceof MomentsError)) throw error;
    const labels: Record<string, string> = {
      'config.policy.humanize.delaySeconds[0]': '发送随机延迟下限', 'config.policy.humanize.delaySeconds[1]': '发送随机延迟上限',
      'config.policy.humanize.backoffSeconds[0]': '失败退避下限', 'config.policy.humanize.backoffSeconds[1]': '失败退避上限',
      'config.policy.humanize.activeHours': '活跃时段', 'config.policy.humanize.minIntervalSeconds': '额外发送间隔',
      'config.policy.humanize.jitterSeconds': '发送时刻抖动', 'config.policy.humanize.maxPublishAttempts': '最大自动尝试次数',
      'config.policy.humanize.enabled': '自动发送开关', 'config.policy.dailyLimit': '每日发表上限',
      'config.policy.minIntervalMinutes': '最小发表间隔', 'config.policy.quietHours': '静默时段',
      'config.scheduler.tickSeconds': '检查间隔', 'config.scheduler.ideaProbability': '每次创作概率',
      'config.scheduler.jitterSeconds': '创作随机延迟', 'config.scheduleEnabled': '自主创作开关',
    };
    let message = error.message;
    for (const [key, label] of Object.entries(labels)) message = message.replaceAll(key, label);
    throw new MomentsError('INVALID_INPUT', message, { cause: error });
  }
  try { new Intl.DateTimeFormat('zh-CN', { timeZone: validated.policy.timeZone }).format(runtimeNow(ctx)); }
  catch { throw new MomentsError('INVALID_INPUT', '时区无效，例如 Asia/Singapore 或 Asia/Shanghai'); }
  const schedule = { scheduleEnabled: validated.scheduleEnabled, scheduler: validated.scheduler };
  const nextPolicy = {
    dailyLimit: validated.policy.dailyLimit, minIntervalMinutes: validated.policy.minIntervalMinutes,
    quietHours: validated.policy.quietHours, timeZone: validated.policy.timeZone, humanize: validated.policy.humanize
  };
  ctx.deps.store.runInTransaction(() => {
    ctx.deps.store.setSetting('schedule_config', JSON.stringify(schedule));
    ctx.deps.store.setSetting('publish_schedule_config', JSON.stringify(nextPolicy));
    // Keep queued delays and retry budgets; every tick rechecks current limits/windows.
    ctx.deps.store.setSetting('scheduler_next_at', '0');
    ctx.deps.store.appendAudit({
      at: iso(ctx), actor: 'owner', action: 'automation_settings_changed', taskId: null,
      previousState: null, nextState: null, reason: '所有者保存自主创作与自动发送调度',
      metadata: { scheduleEnabled: schedule.scheduleEnabled, sendingEnabled: nextPolicy.humanize.enabled }
    });
  });
  Object.assign(ctx.deps.config.policy, nextPolicy);
  return ctx.api.automationView();
}

export async function updateDesktopConnection(ctx: RuntimeContext, input: Record<string, unknown>) {
  if (Object.keys(input).some(key => !['enabled', 'baseUrl'].includes(key)) || typeof input.enabled !== 'boolean') {
    throw new MomentsError('INVALID_INPUT', '桌面连接仅接受 enabled 与本机 baseUrl，不修改发表权限');
  }
  const checkIdle = () => {
    if (ctx.publisher.isBusy || ctx.deps.store.listTasks(['PREPARING', 'PREPARED', 'PUBLISHING'], 1).length) {
      throw new MomentsError('CONFLICT', '存在准备中、已准备或发表中的任务，暂不能修改桌面连接');
    }
  };
  if (ctx.desktopConnectionUpdating) throw new MomentsError('CONFLICT', '正在验证桌面连接，请稍后重试');
  checkIdle();
  ctx.desktopConnectionUpdating = true;
  try {
    const next = parseConfig({
      ...ctx.deps.config, desktopExecutor: {
        ...ctx.deps.config.desktopExecutor, ...input,
      }
    }).desktopExecutor;
    if (next.enabled) {
      const health = await new HttpDesktopExecutor(next, ctx.env).health();
      if (!health.ok) throw new MomentsError('DESKTOP_UNAVAILABLE', health.message);
    }
    checkIdle();
    ctx.deps.store.runInTransaction(() => {
      ctx.deps.store.setSetting('desktop_connection', JSON.stringify({ enabled: next.enabled, baseUrl: next.baseUrl }));
      ctx.deps.store.appendAudit({
        at: iso(ctx), actor: 'owner', action: 'desktop_connection_changed', taskId: null,
        previousState: null, nextState: null, reason: '所有者配置桌面执行器连接',
        metadata: { enabled: next.enabled, baseUrl: next.baseUrl }
      });
    });
    Object.assign(ctx.deps.config.desktopExecutor, next);
    return ctx.api.desktopConnectionView();
  } finally { ctx.desktopConnectionUpdating = false; }
}

export function updatePublishMode(ctx: RuntimeContext, input: Record<string, unknown>): ReturnType<MomentsRuntime['publishModeView']> {
  const mode = input.mode as PublishMode;
  if (!PUBLISH_MODES.includes(mode)) throw new MomentsError('INVALID_INPUT', '发表模式必须是三级选项之一');
  if (input.expectedMode !== undefined && input.expectedMode !== ctx.deps.config.publishMode) {
    throw new MomentsError('CONFLICT', '发表模式已由其他窗口修改，请刷新后重试');
  }
  if (mode === ctx.deps.config.publishMode) {
    ctx.deps.store.setSetting('publish_mode', mode);
    return ctx.api.publishModeView();
  }
  if (ctx.publisher.isBusy || ctx.deps.store.listTasks(['PREPARING', 'PREPARED', 'PUBLISHING'], 1).length) {
    throw new MomentsError('CONFLICT', '存在准备中、已准备或发表中的任务，请先取消或完成该任务再切换模式');
  }
  const previousMode = ctx.deps.config.publishMode;
  ctx.deps.store.runInTransaction(() => {
    ctx.deps.store.setSetting('publish_mode', mode);
    ctx.deps.store.appendAudit({
      at: iso(ctx), actor: 'owner', action: 'publish_mode_changed', taskId: null,
      previousState: null, nextState: null, reason: '所有者通过三级选项修改发表模式', metadata: { previousMode, mode }
    });
  });
  ctx.deps.config.publishMode = mode;
  ctx.deps.config.policy.requireApproval = mode === 'APPROVAL_REQUIRED';
  return ctx.api.publishModeView();
}

export function updateSchedule(ctx: RuntimeContext, input: Record<string, unknown>): ReturnType<MomentsRuntime['scheduleView']> {
  if (Object.keys(input).some((key) => !['scheduleEnabled', 'scheduler'].includes(key))) {
    throw new MomentsError('INVALID_INPUT', '只能修改自主创作调度，不允许修改发布权限或账号');
  }
  const validated = parseConfig({ ...ctx.deps.config, ...ctx.api.scheduleView(), ...input });
  const settings = { scheduleEnabled: validated.scheduleEnabled, scheduler: validated.scheduler };
  ctx.deps.store.setSetting('schedule_config', JSON.stringify(settings));
  ctx.deps.store.upsertMemory('operational', 'schedule_updated', iso(ctx));
  return settings;
}
