/**
 * 拟人化自动发送调度器（运行时服务）。
 *
 * 职责边界：
 * 1. 从数据库读取“已批准”的任务，用纯策略（humanize-policy）决定现在能否发；
 * 2. 把计划、失败次数与最后错误持久化到 system_settings，重启后恢复；
 * 3. 到点后调用**现有 Publisher**（prepare -> publish），由既有状态机、
 *    审批核销、内容哈希、账号绑定、Kill Switch 与 UNCERTAIN 保护再校验一遍。
 *
 * 明确不做：
 * - 不自动批准审批、不修改发布模式、不直接改任务状态；
 * - 不重试 UNCERTAIN / 已点击未确认；
 * - 不直接调用桌面执行器（必须经过 Publisher）；
 * - 日志与通知不含令牌、正文或图片内容。
 */

import { SchedulerContext } from './humanize/context.js';
import type { HumanizeSchedulerDeps, HumanizeStatus, HumanizeTickResult } from './humanize/contracts.js';
import { status } from './humanize/status.js';
import { tick } from './humanize/tick.js';

export class HumanizeScheduler {
  private readonly context: SchedulerContext;

  constructor(deps: HumanizeSchedulerDeps) {
    this.context = new SchedulerContext(this, deps);
  }

  tick(): Promise<HumanizeTickResult> {
    return tick(this.context);
  }

  status(): HumanizeStatus {
    return status(this.context);
  }
}

export { HUMANIZE_STATE_SETTING, type HumanizeAction, type HumanizeQueueView, type HumanizeSchedulerDeps, type HumanizeStatus, type HumanizeTickResult } from './humanize/contracts.js';
