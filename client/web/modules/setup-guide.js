import { state } from "./state.js";
import { markSetupComplete, normalizeSetupData, selectSetupStep, setupActiveStep, setupAllDone, setupDoneCount, setupStepDone } from "./setup-progress.js";
import { SETUP_STEP_IDS } from "./setup-paths.js";
import { badge, h, icon } from "./dom.js";
import { runSetupSelfCheck } from "./setup-checks.js";
import { openFirstRunWelcomeManual } from "./first-run.js";
import { fmtDateTime } from "./format.js";
import { describeError } from "./feedback.js";
import { SETUP_STEPS } from "./setup-guide-data.js";
import { buildSetupList, buildSetupStepDetail } from "./setup-instructions.js";
import { SETUP_SAFETY } from "./setup-diagnostics-data.js";

function buildSetupHero() {
  const data = state.setup.data || normalizeSetupData(null);
  const done = setupDoneCount();
  const total = SETUP_STEP_IDS.length;
  const percent = Math.round((done / total) * 100);
  const completed = data.completed;
  const available = state.setup.available !== false;
  const actions = h('div', { class: 'setup-hero-actions' });
  const checkBtn = h('button', { class: 'btn btn-outline btn-lg', type: 'button', disabled: state.setup.check.status === 'loading' },
    state.setup.check.status === 'loading' ? h('span', { class: 'spinner' }) : icon('refresh', 16),
    state.setup.check.status === 'loading' ? '检测中…' : '环境自检');
  checkBtn.addEventListener('click', () => runSetupSelfCheck());
  actions.appendChild(checkBtn);
  // 「稍后」只关闭本次引导；任何时候都可以从这里重新打开自动配置引导。
  const autoConfigBtn = h('button', {
    class: 'btn btn-outline btn-lg',
    type: 'button',
    title: '重新打开首次启动引导（只读检测；写入需二次确认）',
  }, icon('sparkles', 16), '自动配置本机环境');
  autoConfigBtn.addEventListener('click', () => { openFirstRunWelcomeManual(); });
  actions.appendChild(autoConfigBtn);
  if (!completed) {
    const completeBtn = h('button', {
      class: 'btn btn-primary btn-lg',
      type: 'button',
      disabled: !setupAllDone() || state.setup.saving,
      title: setupAllDone() ? '标记全部步骤完成' : `还有 ${total - done} 步未勾选`,
    }, state.setup.saving ? h('span', { class: 'spinner' }) : icon('check', 16), '完成配置');
    completeBtn.addEventListener('click', markSetupComplete);
    actions.appendChild(completeBtn);
  } else {
    actions.appendChild(h('a', { class: 'btn btn-primary btn-lg', href: '#/dashboard' }, icon('arrow-right', 16), '进入概览'));
  }

  const title = h('h2', { class: 'hero-title' }, completed ? '配置已完成' : '完成首次配置');
  const desc = h('p', { class: 'hero-desc' }, completed
    ? `全部 ${total} 步已完成${data.completedAt ? `（${fmtDateTime(data.completedAt)}）` : ''}。随时可以回来复习命令与排查方法；真实发布仍受一次性审批与执行器开关约束。`
    : '准备程序 → 模型与人格 → WeChatAgent → 账号绑定 → 执行器 → 完整配置。日常自检与发表说明在概览中查看。');

  const progress = h('div', { class: 'setup-progress' },
    h('div', { class: 'setup-progress-head' },
      h('span', {}, completed ? '进度已完成' : '整体进度'),
      h('strong', {}, `${done} / ${total}`),
      h('span', { class: 'setup-progress-percent' }, `${percent}%`),
    ),
    h('div', { class: 'setup-progress-track', role: 'progressbar', 'aria-valuemin': '0', 'aria-valuemax': String(total), 'aria-valuenow': String(done) },
      h('i', { style: { width: `${percent}%` } }),
    ),
    h('div', { class: 'setup-progress-meta' },
      completed ? badge('已完成', 'ok') : badge(done === 0 ? '未开始' : '进行中', done === 0 ? 'muted' : 'primary'),
      available ? null : h('span', { class: 'setup-inline-error' }, '进度接口不可用，勾选不会被保存'),
      data.completedAt ? h('span', {}, `完成于 ${fmtDateTime(data.completedAt)}`) : null,
    ),
  );

  const hero = h('section', { class: 'hero setup-hero' },
    h('div', { class: 'hero-main' },
      title,
      desc,
      h('div', { class: 'setup-hero-meta' },
        h('span', { class: 'meta-pill' }, icon('terminal', 13), '命令均可一键复制'),
        h('span', { class: 'meta-pill' }, icon('shield', 13), '教程不执行批准/发表等业务写操作'),
        h('span', { class: 'meta-pill' }, icon('layers', 13), '进度保存到 setup-state.json'),
      ),
      progress,
    ),
    actions,
  );
  if (available) return hero;
  const wrap = h('div', { class: 'setup-hero-wrap' }, hero);
  wrap.appendChild(h('div', { class: 'notice danger', style: { marginTop: '14px' } }, icon('alert', 15),
    h('span', {}, `配置进度接口不可用：${describeError(state.setup.error).title}（${describeError(state.setup.error).code || 'UNKNOWN'}）。勾选与完成状态不会被保存，但仍可阅读教程。`),
  ));
  return wrap;
}

function buildSetupCompleteCard() {
  const actions = h('div', { class: 'setup-complete-actions' },
    h('a', { class: 'btn btn-primary btn-sm', href: '#/dashboard' }, icon('arrow-right', 14), '进入概览'),
    h('button', {
      class: 'btn btn-outline btn-sm',
      type: 'button',
      onclick: () => selectSetupStep(SETUP_STEPS[0].id, { scroll: true }),
    }, '重看步骤'),
  );
  return h('section', { class: 'card setup-complete-card' },
    h('div', { class: 'card-head' },
      h('div', {}, h('h3', { class: 'card-title' }, icon('shield'), '发表前检查'), h('p', { class: 'card-sub' }, '教程完成不会开启发送；实际行为由三级发表模式和独立调度开关决定')),
      badge('已完成', 'ok'),
    ),
    h('div', { class: 'card-body' },
      buildSetupList(SETUP_SAFETY, 'setup-expect'),
      actions,
    ),
  );
}

function buildSetupLayout() {
  const layout = h('div', { class: 'setup-layout' });
  layout.appendChild(buildSetupStepsCard());
  layout.appendChild(h('div', { class: 'setup-detail-host' }, buildSetupStepDetail(setupActiveStep())));
  return layout;
}

function buildSetupStepsCard() {
  const card = h('section', { class: 'card setup-steps-card' });
  const done = setupDoneCount();
  card.appendChild(h('div', { class: 'card-head' },
    h('div', {}, h('h3', { class: 'card-title' }, icon('compass'), '配置步骤'), h('p', { class: 'card-sub' }, `按顺序完成 · ${done}/${SETUP_STEP_IDS.length} 已完成`)),
  ));
  const list = h('div', { class: 'setup-step-list' });
  for (const step of SETUP_STEPS) {
    const isDone = setupStepDone(step.id);
    const isActive = setupActiveStep().id === step.id;
    const item = h('button', {
      class: `setup-step-item${isDone ? ' done' : ''}${isActive ? ' active' : ''}`,
      type: 'button',
      'aria-current': isActive ? 'step' : 'false',
    },
      h('span', { class: 'setup-step-letter' }, isDone ? icon('check', 13) : step.letter),
      h('span', { class: 'setup-step-meta' },
        h('span', { class: 'setup-step-title' }, step.title),
        h('span', { class: 'setup-step-summary' }, step.summary),
      ),
      h('span', { class: `badge badge-${isDone ? 'ok' : isActive ? 'primary' : 'muted'}` }, isDone ? '已完成' : isActive ? '进行中' : '待开始'),
    );
    item.addEventListener('click', () => selectSetupStep(step.id));
    list.appendChild(item);
  }
  card.appendChild(list);
  card.appendChild(h('div', { class: 'setup-step-foot' },
    h('span', {}, '全部勾选后可标记完成'),
    h('div', { class: 'setup-step-foot-actions' },
      !setupAllDone() ? h('button', {
        class: 'btn btn-ghost btn-sm',
        type: 'button',
        onclick: () => {
          const next = SETUP_STEPS.find((step) => !setupStepDone(step.id));
          if (next) selectSetupStep(next.id, { scroll: true });
        },
      }, '跳到下一步') : null,
      h('button', { class: 'btn btn-outline btn-sm', type: 'button', disabled: !setupAllDone() || state.setup.saving, onclick: markSetupComplete }, icon('check', 14), '标记完成'),
    ),
  ));
  return card;
}

export { buildSetupCompleteCard, buildSetupHero, buildSetupLayout };
