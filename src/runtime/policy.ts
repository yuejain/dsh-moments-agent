import type { WechatClientStatus } from '../adapters/types.js';
import { todayThreshold, type DecisionContext } from '../brain/decision-engine.js';
import { MomentsError } from '../domain/result.js';
import type { RuntimeContext } from './bootstrap.js';

export function assertActive(ctx: RuntimeContext): void {
  if (ctx.stopped) throw new MomentsError('POLICY_DENIED', '运行时已停止');
  if (ctx.control.killSwitch || ctx.deps.config.killSwitch) throw new MomentsError('KILL_SWITCH_ACTIVE', '全局 Kill Switch 已启用');
  if (ctx.control.paused) throw new MomentsError('PAUSED', '系统已暂停');
}

export function memoryTexts(ctx: RuntimeContext): string[] {
  return ctx.deps.store.listMemories(undefined, 20)
    .filter((entry) => entry.kind !== 'operational')
    .map((entry) => `${entry.kind}/${entry.key}: ${entry.value}`.slice(0, 600));
}

export function runtimeNow(ctx: RuntimeContext): Date {
  return ctx.clock();
}

export function iso(ctx: RuntimeContext): string {
  return runtimeNow(ctx).toISOString();
}

/** 桌面直接核验优先；历史 Reader 部署可提供账号上下文。发表前仍会实时复核。 */
export async function resolveAccountId(ctx: RuntimeContext,
  observation?: Promise<WechatClientStatus | null>): Promise<string | null> {
  if (ctx.deps.config.desktopExecutor.enabled) {
    try {
      const status = await (observation ?? ctx.deps.desktop.status());
      if (status?.loggedIn && status.accountId !== null) return status.accountId;
    } catch {
      // 桌面执行器未连接时仍可创作草稿。
    }
  }
  if (ctx.deps.wechat !== null && ctx.deps.config.wechatAgent.enabled) {
    const account = await ctx.deps.wechat.getAccount();
    if (account !== null) return account.accountId;
  }
  if (ctx.deps.config.wechatAgent.account !== '') return ctx.deps.config.wechatAgent.account.toLowerCase();
  return null;
}

export async function decisionContext(ctx: RuntimeContext, extra: { recentIdeaTopics?: readonly string[]; } = {}): Promise<DecisionContext> {
  const now = runtimeNow(ctx);
  const accountId = await ctx.api.resolveAccountId();
  return {
    config: ctx.deps.config,
    now,
    killSwitch: ctx.control.killSwitch || ctx.deps.config.killSwitch,
    paused: ctx.control.paused,
    accountId,
    publishedToday: ctx.deps.store.countPublishedSince(todayThreshold(now, ctx.deps.config.policy.timeZone)),
    lastPublishedAt: ctx.deps.store.latestPublishedAt(),
    recentTexts: ctx.deps.store.recentPublishedTexts(20).map((item) => item.text),
    recentIdeaTopics: extra.recentIdeaTopics,
  };
}
