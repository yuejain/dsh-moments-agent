import { MomentsError } from '../domain/result.js';
import { redactSecrets } from '../security/redaction.js';
import { expirePendingTasks } from '../storage/recovery.js';
import type { RuntimeContext } from './bootstrap.js';
import { MAX_COMMAND_MESSAGES_PER_POLL } from './contracts.js';
import { runtimeNow } from './policy.js';

/** 启动后台轮询与调度；所有 timer 由调用方提供的 disposer 回收。 */
export function start(ctx: RuntimeContext): { stop: () => void; } {
  if (ctx.commandTimerDisposer !== null) return { stop: () => ctx.api.stop() };
  const poll = async (): Promise<void> => {
    if (ctx.stopped) return;
    try {
      const messages = await ctx.deps.ownerChannel.listOwnerMessages(MAX_COMMAND_MESSAGES_PER_POLL);
      if (messages.length > 0) await ctx.api.processOwnerMessages(messages);
    } catch (error) {
      ctx.deps.logger.debug('所有者命令轮询失败', { error: error instanceof Error ? error.message : 'unknown' });
    }
  };
  const schedule = async (): Promise<void> => {
    if (ctx.stopped) return;
    try {
      expirePendingTasks(ctx.deps.store, runtimeNow(ctx), undefined, ctx.deps.config.publishMode === 'APPROVAL_REQUIRED');
      await ctx.api.scanImageImports();
      const settings = ctx.api.scheduleView();
      if (!settings.scheduleEnabled) return;
      const next = Number(ctx.deps.store.getSetting('scheduler_next_at') ?? 0);
      if (Date.now() < next) return;
      ctx.deps.store.setSetting('scheduler_next_at', String(Date.now() +
        settings.scheduler.tickSeconds * 1000 +
        Math.random() * settings.scheduler.jitterSeconds * 1000));
      if (Math.random() >= settings.scheduler.ideaProbability) return;
      await ctx.api.autonomousCycle();
    } catch (error) {
      ctx.deps.logger.warn('自主创作循环失败', { error: error instanceof Error ? error.message : 'unknown' });
    }
  };
  ctx.commandTimerDisposer = scheduleInterval(ctx, poll, ctx.deps.config.wechatAgent.pollIntervalMs);
  ctx.scheduleTimerDisposer = scheduleInterval(ctx, schedule, Math.min(10, ctx.deps.config.scheduler.tickSeconds) * 1000);
  // 拟人化自动发送独立 tick：默认关闭时立即返回，不读写数据库、不触达外部服务。
  ctx.humanizeTimerDisposer = scheduleInterval(ctx, async () => {
    if (ctx.stopped) return;
    try {
      await ctx.humanizeScheduler.tick();
    } catch (error) {
      ctx.deps.logger.warn('拟人化自动发送 tick 失败', { error: redactSecrets(String(error)) });
    }
  }, Math.min(10, ctx.deps.config.scheduler.tickSeconds) * 1000);
  return { stop: () => ctx.api.stop() };
}

export function scheduleInterval(ctx: RuntimeContext, callback: () => void | Promise<void>, delayMs: number): () => void {
  const handle = setInterval(() => {
    const operation = Promise.resolve().then(callback).catch((error: unknown) => {
      if (!ctx.stopped) ctx.deps.logger.warn('后台操作失败', { error: redactSecrets(String(error)) });
    });
    ctx.pending.add(operation);
    void operation.finally(() => ctx.pending.delete(operation));
  }, delayMs);
  if (typeof handle.unref === 'function') handle.unref();
  return () => clearInterval(handle);
}

export function stop(ctx: RuntimeContext): void {
  ctx.stopped = true;
  ctx.abort.abort();
  ctx.commandTimerDisposer?.();
  ctx.scheduleTimerDisposer?.();
  ctx.humanizeTimerDisposer?.();
  ctx.commandTimerDisposer = null;
  ctx.scheduleTimerDisposer = null;
  ctx.humanizeTimerDisposer = null;
}

export async function trackTool<T>(ctx: RuntimeContext, operation: () => Promise<T>): Promise<T> {
  if (ctx.stopped) throw new MomentsError('POLICY_DENIED', '插件正在停止');
  const result = operation();
  const settled = result.then(() => { }, () => { });
  ctx.pending.add(settled);
  try { return await result; } finally { ctx.pending.delete(settled); }
}
