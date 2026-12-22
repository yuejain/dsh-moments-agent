import { makeRuntime } from './flow.mjs';
import {
  COMPOSE_JSON,
  createTestContext,
  deepMerge,
  IDEA_JSON,
  MockDesktop,
  MockImageFacade,
  MockLlm,
  MockOwnerChannel,
  REVIEW_JSON,
} from './mock.mjs';

/** 2026-10-20T02:30:00Z = 10:30 Asia/Shanghai，落在 09:00-12:00 活跃时段内。 */
export const CLOCK_START = '2026-10-20T02:30:00.000Z';

export function mutableClock(startIso = CLOCK_START) {
  let current = new Date(startIso);
  return {
    clock: () => new Date(current),
    now: () => new Date(current),
    advance(seconds) {
      current = new Date(current.getTime() + seconds * 1000);
      return new Date(current);
    },
  };
}

/** 与线上一致的第三档配置：开启自动发送、活跃时段 09:00-12:00、默认零延迟便于断言。 */
export function autonomousConfig(overrides = {}) {
  return deepMerge(
    {
      publishMode: 'POLICY_AUTONOMOUS',
      policy: {
        dailyLimit: 3,
        minIntervalMinutes: 0,
        quietHours: ['23:00', '08:00'],
        humanize: {
          enabled: true,
          delaySeconds: [0, 0],
          activeHours: ['09:00', '12:00'],
          minIntervalSeconds: 0,
          jitterSeconds: 0,
          maxPublishAttempts: 2,
          backoffSeconds: [60, 60],
        },
      },
    },
    overrides,
  );
}

/** 创建已审核通过（READY_TO_PUBLISH）的第三档任务；默认 Mock 执行器允许发表。 */
export async function setupAutonomous(options = {}) {
  const clock = options.clock ?? mutableClock(options.startIso);
  const context = await createTestContext({
    config: autonomousConfig(options.config ?? {}),
    llm: options.llm ?? new MockLlm({ idea: [IDEA_JSON], compose: [COMPOSE_JSON], review: [REVIEW_JSON, REVIEW_JSON] }),
    desktop: options.desktop ?? new MockDesktop({ health: { allowPublish: true } }),
    channel: options.channel ?? new MockOwnerChannel(),
    image: options.image ?? new MockImageFacade(),
  });
  const runtime = makeRuntime(context, { clock: clock.clock });
  const created = await runtime.createIdea({ topic: '为什么本地小模型值得被认真对待' });
  if (created.task === null) throw new Error(`创建想法失败：${created.reason}`);
  const taskId = created.task.taskId;
  await runtime.composeDraft(taskId);
  const reviewed = await runtime.reviewDraft(taskId);
  return { ...context, runtime, clock, taskId, reviewed };
}

/** 记录 Publisher 实际迁移序列（审计按 at DESC 排序，同一注入时钟下顺序不可靠）。 */
export function recordTransitions(setup) {
  const transitions = [];
  const original = setup.store.transitionTask.bind(setup.store);
  setup.store.transitionTask = (taskId, input) => {
    const result = original(taskId, input);
    if (taskId === setup.taskId && result.previousState !== input.nextState) {
      transitions.push({ from: result.previousState, to: input.nextState, actor: input.actor });
    }
    return result;
  };
  return transitions;
}

export function desktopCalls(setup, method) {
  return setup.desktop.calls.filter((call) => call.method === method);
}
