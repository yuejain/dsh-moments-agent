import { selectSetupStep, setupStepDone, toggleSetupStep } from "./setup-progress.js";
import { SETUP_STEPS } from "./setup-guide-data.js";
import { copyButton, h, icon } from "./dom.js";
import { state } from "./state.js";
import { SETUP_ERROR_ROWS } from "./setup-diagnostics-data.js";
import { buildAutoConfigCard } from "./discovery-actions.js";

function buildSetupStepDetail(step) {
  const done = setupStepDone(step.id);
  const index = SETUP_STEPS.findIndex((item) => item.id === step.id);
  const prev = index > 0 ? SETUP_STEPS[index - 1] : null;
  const next = index < SETUP_STEPS.length - 1 ? SETUP_STEPS[index + 1] : null;

  const card = h('section', { class: 'card setup-step-detail' });
  const toggle = h('button', {
    class: `setup-toggle${done ? ' done' : ''}`,
    type: 'button',
    'aria-pressed': done ? 'true' : 'false',
    disabled: state.setup.saving,
    title: done ? '点击取消本步完成标记' : '标记本步已完成',
  }, done ? icon('check', 15) : h('span', { class: 'setup-toggle-dot' }), done ? '已完成' : '标记本步完成');
  toggle.addEventListener('click', () => toggleSetupStep(step.id, !done));

  card.appendChild(h('div', { class: 'setup-detail-head' },
    h('div', { class: 'setup-detail-title-wrap' },
      h('div', { class: 'setup-letter-badge' }, step.letter),
      h('div', {},
        h('div', { class: 'setup-detail-eyebrow' }, `第 ${index + 1} / ${SETUP_STEPS.length} 步`),
        h('h2', { class: 'setup-detail-title' }, step.title),
        h('p', { class: 'setup-detail-summary' }, step.summary),
      ),
    ),
    toggle,
  ));

  const body = h('div', { class: 'setup-detail-body' });
  body.appendChild(h('div', { class: 'setup-goal' }, icon('info', 15), h('p', {}, step.goal)));
  if (Array.isArray(step.prereqs) && step.prereqs.length > 0) {
    body.appendChild(h('div', { class: 'setup-section' },
      h('h4', { class: 'setup-section-title' }, '前置条件'),
      buildSetupList(step.prereqs, 'setup-prereq'),
    ));
  }
  body.appendChild(h('div', { class: 'setup-section' },
    h('h4', { class: 'setup-section-title' }, '操作步骤'),
    (step.blocks || []).map((block) => buildSetupBlock(block)),
  ));
  if (Array.isArray(step.expected) && step.expected.length > 0) {
    body.appendChild(h('div', { class: 'setup-section' },
      h('h4', { class: 'setup-section-title' }, icon('check', 14), '预期的结果'),
      buildSetupList(step.expected, 'setup-expect'),
    ));
  }
  if (Array.isArray(step.troubleshoot) && step.troubleshoot.length > 0) {
    const rows = h('div', { class: 'setup-trouble-list' });
    for (const item of step.troubleshoot) {
      rows.appendChild(h('div', { class: 'setup-trouble-item' },
        h('div', { class: 'setup-trouble-problem' }, icon('alert', 13), h('span', {}, item.problem)),
        h('p', { class: 'setup-trouble-action' }, item.action),
      ));
    }
    body.appendChild(h('div', { class: 'setup-section' },
      h('h4', { class: 'setup-section-title' }, icon('alert', 14), '失败时排查'),
      rows,
    ));
  }
  if (Array.isArray(step.codes) && step.codes.length > 0) {
    body.appendChild(h('div', { class: 'setup-section setup-code-links' },
      h('span', { class: 'setup-code-label' }, '相关错误码'),
      step.codes.map((code) => h('button', {
        class: 'badge badge-muted setup-code-chip',
        type: 'button',
        title: '查看错误速查',
        onclick: () => {
          const details = document.querySelector(`#setup-error-${SETUP_ERROR_ROWS.findIndex((row) => row.code === code)}`);
          if (details) details.open = true;
          if (details && typeof details.scrollIntoView === 'function') details.scrollIntoView({ behavior: 'smooth', block: 'center' });
        },
      }, code)),
    ));
  }
  card.appendChild(body);

  card.appendChild(h('div', { class: 'setup-detail-foot' },
    prev ? h('button', { class: 'btn btn-ghost', type: 'button', onclick: () => selectSetupStep(prev.id, { scroll: true }) }, `← ${prev.letter} ${prev.title}`) : h('span', {}),
    h('div', { class: 'setup-detail-foot-right' },
      h('a', { class: 'btn btn-ghost btn-sm', href: '#/setup', onclick: (event) => { event.preventDefault(); selectSetupStep(SETUP_STEPS[0].id); } }, '回到第一页'),
      next ? h('button', { class: 'btn btn-outline', type: 'button', onclick: () => selectSetupStep(next.id, { scroll: true }) }, `${next.letter} ${next.title}`, icon('chevron', 14)) : null,
    ),
  ));
  return card;
}

function buildSetupList(items, className) {
  const list = h('ul', { class: `setup-list ${className}` });
  for (const item of items) {
    list.appendChild(h('li', {}, icon(className === 'setup-expect' ? 'check' : 'chevron', 12), h('span', {}, item)));
  }
  return list;
}

function buildSetupBlock(block) {
  if (!block || typeof block !== 'object') return null;
  if (block.type === 'p') return h('p', { class: 'setup-text' }, block.text);
  if (block.type === 'ul') return buildSetupList(block.items || [], 'setup-bullet');
  if (block.type === 'cmd') return buildSetupCmd(block);
  if (block.type === 'auto-config') return buildAutoConfigCard();
  if (block.type === 'callout') {
    const tone = block.tone === 'danger' ? 'danger' : block.tone === 'warn' ? 'warn' : 'info';
    return h('div', { class: `setup-callout ${tone}` },
      icon(tone === 'info' ? 'info' : 'alert', 15),
      h('div', {},
        block.title ? h('strong', {}, block.title) : null,
        h('p', {}, block.text),
      ),
    );
  }
  return null;
}

function buildSetupCmd(block) {
  const codeNode = h('code', {});
  codeNode.textContent = block.code;
  const pre = h('pre', { class: 'setup-code' }, codeNode);
  return h('div', { class: 'setup-cmd' },
    h('div', { class: 'setup-cmd-head' },
      h('span', { class: 'setup-cmd-label' }, icon('terminal', 13), block.label || '命令'),
      copyButton(() => block.code, { label: '复制命令', size: 'sm' }),
    ),
    pre,
    block.note ? h('p', { class: 'setup-cmd-note' }, block.note) : null,
  );
}

export { buildSetupCmd, buildSetupList, buildSetupStepDetail };
