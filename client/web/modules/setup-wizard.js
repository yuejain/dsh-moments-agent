import { $, badge, h, icon } from "./dom.js";
import { SETUP_ERROR_ROWS, SETUP_SAFETY } from "./setup-diagnostics-data.js";
import { session, state } from "./state.js";
import { SETUP_STEPS } from "./setup-guide-data.js";
import { describeError, toast } from "./feedback.js";
import { markSetupComplete, normalizeSetupData, selectSetupStep, setupAllDone, setupDoneCount, setupStepDone, toggleSetupStep } from "./setup-progress.js";
import { SETUP_STEP_IDS } from "./setup-paths.js";
import { buildSetupCmd, buildSetupList } from "./setup-instructions.js";

function buildSetupErrorsCard() {
  const card = h('section', { class: 'card setup-error-card' });
  card.appendChild(h('div', { class: 'card-head' },
    h('div', {}, h('h3', { class: 'card-title' }, icon('alert'), '常见错误速查'), h('p', { class: 'card-sub' }, '查看原因与处理方法')),
  ));
  const list = h('div', { class: 'setup-error-list' });
  SETUP_ERROR_ROWS.forEach((row, index) => {
    const details = h('details', { class: 'setup-error-item', id: `setup-error-${index}` },
      h('summary', {},
        h('span', { class: 'setup-error-code' }, row.code),
        h('span', { class: 'setup-error-symptom' }, row.symptom),
        icon('chevron', 13),
      ),
      h('div', { class: 'setup-error-body' },
        h('p', {}, h('strong', {}, '原因：'), row.cause),
        h('p', {}, h('strong', {}, '处理：'), row.fix),
      ),
    );
    list.appendChild(details);
  });
  card.appendChild(list);
  return card;
}

/* -------------------------- 首次运行向导（全屏） -------------------------- */
function maybeAutoOpenSetupWizard() {
  const setup = state.setup;
  if (!setup.data || setup.data.completed || setup.sessionSkip || setup.autoOpened) return;
  if (session.currentRoute && session.currentRoute.name !== 'dashboard') return;
  // 首次启动自动配置引导接管自动弹出（含 localStorage dismiss 语义）；
  // 只有首次启动接口不可用时，才回退到旧的全屏教程向导。
  if (state.firstrun.info) return;
  setup.autoOpened = true;
  openSetupWizard(0);
}

function openSetupWizard(index = 0) {
  state.setup.wizardOpen = true;
  state.setup.wizardIndex = Math.min(Math.max(index, 0), SETUP_STEPS.length + 1);
  renderSetupWizard();
  window.setTimeout(() => {
    const wizard = $('#setup-wizard');
    const focusTarget = wizard && wizard.querySelector('button, a[href]');
    if (focusTarget) focusTarget.focus();
  }, 30);
}

function closeSetupWizard({ skipped = false } = {}) {
  state.setup.wizardOpen = false;
  if (skipped && !(state.setup.data && state.setup.data.completed)) {
    state.setup.sessionSkip = true;
    toast('可以先跳过', '已打开「首次配置」页面；下次启动还会自动提醒，也可以随时从左侧进入。', 'info', { duration: 5000 });
  }
  renderSetupWizard();
}

function renderSetupWizard() {
  const root = $('#setup-wizard');
  if (!root) return;
  if (!state.setup.wizardOpen) {
    root.hidden = true;
    root.replaceChildren();
    return;
  }
  root.hidden = false;
  const data = state.setup.data || normalizeSetupData(null);
  const done = setupDoneCount();
  const wizardIndex = state.setup.wizardIndex;
  const overlay = h('div', { class: 'setup-wizard-overlay' });
  overlay.addEventListener('click', () => closeSetupWizard({ skipped: true }));
  const panel = h('div', { class: 'setup-wizard-panel', role: 'dialog', 'aria-modal': 'true', 'aria-label': '首次配置向导' });

  const head = h('div', { class: 'setup-wizard-head' },
    h('div', { class: 'setup-wizard-brand' },
      h('span', { class: 'setup-wizard-logo' }, icon('compass', 18)),
      h('div', {},
        h('strong', {}, '第一次配置'),
        h('span', {}, `首次连接 · ${SETUP_STEPS.length} 步`),
      ),
    ),
    h('div', { class: 'setup-wizard-progress' },
      h('span', {}, `${done}/${SETUP_STEP_IDS.length}`),
      h('div', { class: 'setup-wizard-track' }, h('i', { style: { width: `${Math.round((done / SETUP_STEP_IDS.length) * 100)}%` } })),
    ),
    h('button', {
      class: 'btn btn-ghost btn-sm',
      type: 'button',
      onclick: () => closeSetupWizard({ skipped: true }),
      title: '稍后再说（Esc）',
    }, icon('x', 14), '稍后再说'),
  );
  panel.appendChild(head);
  const body = h('div', { class: 'setup-wizard-body' });
  if (state.setup.available === false) {
    const info = describeError(state.setup.error);
    body.appendChild(h('div', { class: 'notice danger', style: { marginBottom: '14px' } }, icon('alert', 15),
      h('span', {}, `进度接口不可用：${info.title}${info.code ? `（${info.code}）` : ''}。教程可阅读，但勾选与完成状态不会被保存；修复后刷新页面重试。`),
    ));
  }
  if (wizardIndex === 0) body.appendChild(buildSetupWizardIntro());
  else if (wizardIndex >= 1 && wizardIndex <= SETUP_STEPS.length) body.appendChild(buildSetupWizardStep(wizardIndex - 1));
  else body.appendChild(buildSetupWizardDone());
  panel.appendChild(body);
  panel.appendChild(buildSetupWizardFoot());
  root.replaceChildren(overlay, panel);
  window.setTimeout(() => {
    if (!state.setup.wizardOpen) return;
    const first = panel.querySelector('.setup-wizard-foot button:not([disabled]), .setup-wizard-body button:not([disabled])');
    if (first) first.focus();
  }, 30);
}

function buildSetupWizardIntro() {
  const list = h('div', { class: 'setup-wizard-steps-preview' });
  SETUP_STEPS.forEach((step, index) => {
    const isDone = setupStepDone(step.id);
    const item = h('button', { class: 'setup-wizard-preview-item', type: 'button' },
      h('span', { class: `setup-wizard-preview-index${isDone ? ' done' : ''}` }, isDone ? icon('check', 12) : String(index + 1)),
      h('span', {},
        h('strong', {}, `${step.letter} · ${step.title}`),
        h('span', {}, step.summary),
      ),
      isDone ? badge('已完成', 'ok', false) : null,
    );
    item.addEventListener('click', () => { state.setup.wizardIndex = index + 1; renderSetupWizard(); });
    list.appendChild(item);
  });
  return h('div', { class: 'setup-wizard-intro' },
    h('h2', {}, '这台机器还差几步，才能真正发第一条朋友圈。'),
    h('p', { class: 'setup-wizard-lead' }, '本向导读取本机健康状态并保存勾选进度，不会批准、准备或发表内容。配置完成后到设置页选择三级发表模式：仅准备、审批后发表，或审核通过后直接发表。'),
    h('div', { class: 'setup-wizard-safety' },
      icon('shield', 16),
      h('ul', {}, SETUP_SAFETY.slice(0, 3).map((text) => h('li', {}, text))),
    ),
    list,
  );
}

function buildSetupWizardStep(stepIndex) {
  const step = SETUP_STEPS[stepIndex];
  const done = setupStepDone(step.id);
  const commands = (step.blocks || []).filter((block) => block.type === 'cmd');
  const firstCommand = commands[0];
  const toggle = h('button', {
    class: `setup-toggle${done ? ' done' : ''}`,
    type: 'button',
    'aria-pressed': done ? 'true' : 'false',
    disabled: state.setup.saving,
    onclick: () => toggleSetupStep(step.id, !done),
  }, done ? icon('check', 15) : h('span', { class: 'setup-toggle-dot' }), done ? '本步已完成' : '标记本步完成');

  const wrap = h('div', { class: 'setup-wizard-step' },
    h('div', { class: 'setup-wizard-step-eyebrow' }, `第 ${stepIndex + 1} / ${SETUP_STEPS.length} 步 · ${step.letter}`),
    h('h2', {}, step.title),
    h('p', { class: 'setup-wizard-lead' }, step.goal),
    h('div', { class: 'setup-wizard-facts' },
      h('span', { class: 'meta-pill' }, icon('info', 13), step.summary),
      h('span', { class: 'meta-pill' }, icon('layers', 13), `${step.prereqs ? step.prereqs.length : 0} 个前置条件`),
    ),
    firstCommand ? buildSetupCmd(firstCommand) : null,
    h('div', { class: 'setup-wizard-expected' },
      h('strong', {}, '完成后应看到'),
      buildSetupList(step.expected || [], 'setup-expect'),
    ),
    h('div', { class: 'setup-wizard-toggle-row' }, toggle,
      h('a', {
        class: 'btn btn-ghost btn-sm',
        href: `#/setup/${encodeURIComponent(step.id)}`,
        onclick: (event) => { event.preventDefault(); closeSetupWizard({ skipped: false }); selectSetupStep(step.id, { scroll: true }); },
      }, '在完整教程里查看排查项', icon('arrow-right', 13)),
    ),
    step.codes && step.codes.length > 0 ? h('div', { class: 'setup-wizard-codes' },
      h('span', {}, '相关错误：'),
      step.codes.map((code) => h('span', { class: 'badge badge-muted' }, code)),
    ) : null,
  );
  return wrap;
}

function buildSetupWizardDone() {
  return h('div', { class: 'setup-wizard-done' },
    h('div', { class: 'setup-wizard-done-icon' }, icon('check', 28)),
    h('h2', {}, '配置已完成'),
    h('p', { class: 'setup-wizard-lead' }, '以后启动不会再自动弹出这套向导；你可以在左侧「首次配置」或设置页重新打开。'),
    h('div', { class: 'setup-wizard-safety' },
      icon('shield', 16),
      h('ul', {}, SETUP_SAFETY.slice(0, 4).map((text) => h('li', {}, text))),
    ),
    h('div', { class: 'setup-wizard-done-actions' },
      h('a', { class: 'btn btn-primary', href: '#/dashboard', onclick: () => closeSetupWizard({ skipped: false }) }, '进入概览', icon('arrow-right', 15)),
      h('a', { class: 'btn btn-outline', href: '#/setup', onclick: (event) => { event.preventDefault(); closeSetupWizard({ skipped: false }); selectSetupStep(SETUP_STEPS[0].id); } }, '查看完整教程'),
    ),
  );
}

function buildSetupWizardFoot() {
  const index = state.setup.wizardIndex;
  const foot = h('div', { class: 'setup-wizard-foot' });
  if (index === 0) {
    foot.appendChild(h('button', { class: 'btn btn-ghost', type: 'button', onclick: () => closeSetupWizard({ skipped: true }) }, '稍后再说'));
    foot.appendChild(h('button', { class: 'btn btn-primary', type: 'button', onclick: () => { state.setup.wizardIndex = 1; renderSetupWizard(); } }, '开始配置', icon('arrow-right', 15)));
    return foot;
  }
  if (index >= 1 && index <= SETUP_STEPS.length) {
    foot.appendChild(h('button', { class: 'btn btn-ghost', type: 'button', onclick: () => { state.setup.wizardIndex = Math.max(0, index - 1); renderSetupWizard(); } }, '上一步'));
    foot.appendChild(h('span', { class: 'setup-wizard-foot-note' }, setupAllDone() ? '全部步骤已完成，可以完成配置' : `还差 ${SETUP_STEP_IDS.length - setupDoneCount()} 步；可先关闭，在教程页继续`));
    if (index === SETUP_STEPS.length) {
      foot.appendChild(h('button', {
        class: 'btn btn-primary',
        type: 'button',
        disabled: !setupAllDone() || state.setup.saving,
        onclick: markSetupComplete,
      }, state.setup.saving ? h('span', { class: 'spinner' }) : icon('check', 15), setupAllDone() ? '完成配置' : '还有步骤未完成'));
    } else {
      foot.appendChild(h('button', {
        class: 'btn btn-primary',
        type: 'button',
        onclick: () => { state.setup.wizardIndex = Math.min(SETUP_STEPS.length, index + 1); renderSetupWizard(); },
      }, '下一步', icon('arrow-right', 15)));
    }
    return foot;
  }
  foot.appendChild(h('button', { class: 'btn btn-primary', type: 'button', onclick: () => closeSetupWizard({ skipped: false }) }, '关闭向导'));
  return foot;
}

function setupWizardTrapFocus(event) {
  const root = $('#setup-wizard');
  if (!root) return;
  const focusables = Array.from(root.querySelectorAll('button:not([disabled]), a[href], input:not([disabled])'));
  if (focusables.length === 0) return;
  const first = focusables[0];
  const last = focusables[focusables.length - 1];
  if (event.shiftKey && document.activeElement === first) {
    event.preventDefault();
    last.focus();
  } else if (!event.shiftKey && document.activeElement === last) {
    event.preventDefault();
    first.focus();
  }
}

export { buildSetupErrorsCard, closeSetupWizard, maybeAutoOpenSetupWizard, openSetupWizard, renderSetupWizard, setupWizardTrapFocus };
