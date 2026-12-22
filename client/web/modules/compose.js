import { draftOutcome } from "./draft-outcome.js";
import { session, state } from "./state.js";
import { $, badge, h, icon } from "./dom.js";
import { renderCreateResult } from "./compose-result.js";
import { SOURCE_TYPE_OPTIONS } from "./labels.js";
import { api } from "./api.js";
import { describeError, toast } from "./feedback.js";
import { loadCore } from "./snapshot.js";

const CREATE_STEPS = [
  { name: '选题', desc: '读取主题、来源与创作动机，判断是否值得表达' },
  { name: '文案与配图', desc: '生成正文，并按配图描述准备图片' },
  { name: '审核', desc: '隐私、来源与语气的模型复核' },
  { name: '申请审批', desc: '根据发表模式决定是否需要所有者审批' },
];

function clearCreateTimers() {
  for (const timer of state.create.timers) window.clearTimeout(timer);
  state.create.timers = [];
}

async function renderCreate(token) {
  if (token !== session.renderSeq) return;
  const page = $('#page');
  const root = h('div', { class: 'page' });
  const layout = h('div', { class: 'create-layout' });
  layout.appendChild(buildCreateFormCard());
  layout.appendChild(buildCreateSideCard());
  root.appendChild(layout);
  const resultSlot = h('div', { id: 'create-result' });
  root.appendChild(resultSlot);
  page.replaceChildren(root);
  renderCreateResult();
  if (state.create.running) scheduleCreateStageTimers();
}

function buildCreateFormCard() {
  const form = state.create.form;
  const formCard = h('section', { class: 'card' });
  const head = h('div', { class: 'card-head' },
    h('div', {},
      h('h3', { class: 'card-title' }, icon('spark'), '创作指令'),
      h('p', { class: 'card-sub' }, '留空的字段由模型自行判断；事实性主题必须提供可核对来源。'),
    ),
    badge('一键工作流', 'primary', false),
  );

  const topic = h('input', { class: 'input', type: 'text', id: 'create-topic', maxlength: '120', placeholder: '例如：第一次用自己的账号发朋友圈', value: form.topic });
  topic.addEventListener('input', () => { form.topic = topic.value; });
  const sourceType = h('select', { class: 'select', id: 'create-source' });
  for (const option of SOURCE_TYPE_OPTIONS) {
    const item = h('option', { value: option.value }, option.label);
    if (form.sourceType === option.value) item.selected = true;
    sourceType.appendChild(item);
  }
  sourceType.addEventListener('change', () => { form.sourceType = sourceType.value; });
  const evidence = h('textarea', { class: 'textarea', id: 'create-evidence', maxlength: '2000', placeholder: '例如：本机 DSH Moments Agent 实机验证记录；或文章 / 新闻链接与标题', value: form.sourceEvidence });
  evidence.addEventListener('input', () => { form.sourceEvidence = evidence.value; });
  const motivation = h('textarea', { class: 'textarea', id: 'create-motivation', rows: '2', maxlength: '400', placeholder: '例如：记录一次人机协作的边界观察', value: form.motivation });
  motivation.addEventListener('input', () => { form.motivation = motivation.value; });
  const imagePrompt = h('textarea', { class: 'textarea', rows: '2', maxlength: '2000', placeholder: '描述画面内容、风格和构图', 'aria-label': '配图描述', value: form.imagePrompt || '' });
  imagePrompt.addEventListener('input', () => { form.imagePrompt = imagePrompt.value; });
  const localIllustration = state.health?.images?.details?.capabilities?.some(
    item => item.provider === 'local_illustration' && item.available && item.supportsGeneration && !item.requiresUserAction,
  );

  const submitBtn = h('button', { class: 'btn btn-primary btn-lg', type: 'button', id: 'create-submit' },
    state.create.running ? h('span', { class: 'spinner' }) : icon('sparkles', 17),
    state.create.running ? '正在生成…' : '生成并审核草稿',
  );
  submitBtn.disabled = state.create.running;
  submitBtn.addEventListener('click', submitCreate);

  formCard.appendChild(head);
  formCard.appendChild(h('div', { class: 'card-body' },
    h('div', { class: 'field' },
      h('label', { class: 'field-label', for: 'create-topic' }, h('span', {}, '主题'), h('span', { class: 'field-hint' }, '可留空')),
      topic,
    ),
    h('div', { class: 'field' },
      h('label', { class: 'field-label', for: 'create-source' }, h('span', {}, '来源类型'), h('span', { class: 'field-hint' }, '决定内容的表达方式')),
      h('div', { class: 'select-wrap' }, sourceType),
    ),
    h('div', { class: 'field' },
      h('label', { class: 'field-label', for: 'create-evidence' }, h('span', {}, '来源依据'), h('span', { class: 'field-hint' }, '事实性内容必须给')),
      evidence,
    ),
    h('div', { class: 'field' },
      h('label', { class: 'field-label', for: 'create-motivation' }, h('span', {}, '创作动机'), h('span', { class: 'field-hint' }, '为什么值得说')),
      motivation,
    ),
    h('div', { class: 'field' },
      h('label', { class: 'field-label' }, '配图描述（可选）'), imagePrompt,
      localIllustration ? h('p', { class: 'field-hint' }, '本地插画支持山湖日落、城市雨夜、林间小径。') : null,
    ),
    h('div', { class: 'form-footer' },
      h('p', { class: 'form-note' }, '填写配图描述即可同时创建图片任务，在生成结果中核对正文和配图。'),
      submitBtn,
    ),
  ));
  return formCard;
}

function buildCreateSideCard() {
  const stepsHost = h('div', { class: 'steps', id: 'create-steps' });
  updateCreateSteps(stepsHost);
  const statusHost = h('div', { id: 'create-status' });
  updateCreateSideStatus(statusHost);
  return h('section', { class: 'card' },
    h('div', { class: 'card-head' },
      h('div', {}, h('h3', { class: 'card-title' }, icon('terminal'), '工作流进度'), h('p', { class: 'card-sub' }, '选题 → 文案 → 审核 → 申请审批')),
    ),
    h('div', { class: 'card-body' }, stepsHost, statusHost),
  );
}

function createStepStates() {
  const info = state.create;
  if (info.running) {
    return CREATE_STEPS.map(() => 'idle');
  }
  if (info.error) {
    return CREATE_STEPS.map(() => 'idle');
  }
  const result = info.result;
  if (!result) return CREATE_STEPS.map(() => 'idle');
  if (result.silent) return CREATE_STEPS.map((_, index) => (index === 0 ? 'done' : 'idle'));
  if (result.imagePending || result.image?.requiresUserAction) return ['done', 'active', 'idle', 'idle'];
  if (result.image?.errorCode) return ['done', 'fail', 'idle', 'idle'];
  if (!result.review) return ['done', 'done', 'idle', 'idle'];
  const reviewPassed = result.review && result.review.passed;
  if (!reviewPassed) {
    return CREATE_STEPS.map((_, index) => (index < 2 ? 'done' : index === 2 ? 'fail' : 'idle'));
  }
  return ['done', 'done', 'done', result.approval ? 'done' : 'idle'];
}

function updateCreateSteps(host) {
  if (!host) return;
  const states = createStepStates();
  host.replaceChildren();
  CREATE_STEPS.forEach((step, index) => {
    const stepState = states[index];
    const dotContent = stepState === 'done' ? icon('check', 13)
      : stepState === 'fail' ? icon('x', 13)
        : stepState === 'active' ? icon('spark', 13)
          : String(index + 1);
    host.appendChild(h('div', { class: `step ${stepState === 'idle' ? '' : stepState}` },
      h('div', { class: 'step-dot' }, dotContent),
      h('div', {},
        h('p', { class: 'step-name' }, step.name),
        h('p', { class: 'step-desc' }, step.desc),
      ),
    ));
  });
}

function updateCreateSideStatus(host) {
  if (!host) return;
  const info = state.create;
  host.replaceChildren();
  if (info.running) {
    const seconds = Math.max(0, Math.floor((Date.now() - info.startedAt) / 1000));
    host.appendChild(h('div', { class: 'notice', style: { marginTop: '16px' } },
      icon('info', 15),
      h('span', {}, `正在生成并审核草稿，已用时 ${seconds} 秒。本次操作不会发表。`),
    ));
  } else if (info.error) {
    host.appendChild(h('div', { class: 'notice danger', style: { marginTop: '16px' } },
      icon('alert', 15),
      h('span', {}, '工作流失败，结果区会展示后端返回的原始错误码与说明。'),
    ));
  } else if (info.result && info.result.silent) {
    host.appendChild(h('div', { class: 'notice warn', style: { marginTop: '16px' } },
      icon('info', 15),
      h('span', {}, info.result.reason || '本次未生成草稿。'),
    ));
  } else if (info.result) {
    const outcome = draftOutcome(info.result);
    host.appendChild(h('div', { class: outcome.tone === 'warn' ? 'notice warn' : 'notice', style: { marginTop: '16px' } },
      icon(outcome.tone === 'success' ? 'check' : 'info', 15),
      h('span', {}, outcome.title),
    ));
  } else {
    host.appendChild(h('div', { class: 'notice', style: { marginTop: '16px' } },
      icon('info', 15),
      h('span', {}, '生成后可在结果区查看草稿，进入任务详情继续操作。'),
    ));
  }
}

function refreshCreatePanels() {
  const stepsHost = $('#create-steps');
  const statusHost = $('#create-status');
  if (stepsHost) updateCreateSteps(stepsHost);
  if (statusHost) updateCreateSideStatus(statusHost);
  const submitBtn = $('#create-submit');
  if (submitBtn) {
    submitBtn.disabled = state.create.running;
    submitBtn.replaceChildren(
      state.create.running ? h('span', { class: 'spinner' }) : icon('sparkles', 17),
      state.create.running ? '正在生成…' : '生成并审核草稿',
    );
  }
  renderCreateResult();
}

function scheduleCreateStageTimers() {
  clearCreateTimers();
  // The workflow only returns terminal states. Elapsed time cannot establish a completed review.
  state.create.timers.push(window.setInterval(() => updateCreateSideStatus($('#create-status')), 1000));
}

async function submitCreate() {
  if (state.create.running) return;
  state.create.running = true;
  state.create.startedAt = Date.now();
  state.create.result = null;
  state.create.error = null;
  refreshCreatePanels();
  scheduleCreateStageTimers();
  const form = state.create.form;
  const input = {};
  if (form.topic.trim()) input.topic = form.topic.trim();
  if (form.sourceType) input.sourceType = form.sourceType;
  if (form.sourceEvidence.trim()) input.sourceEvidence = form.sourceEvidence.trim();
  if (form.motivation.trim()) input.motivation = form.motivation.trim();
  if (form.imagePrompt?.trim()) input.imagePrompt = form.imagePrompt.trim();
  try {
    const result = await api.workflowDraft(input);
    state.create.result = result || { silent: true, reason: '后端没有返回结果' };
    state.create.running = false;
    clearCreateTimers();
    refreshCreatePanels();
    if (state.create.result.silent) {
      toast('本次未生成草稿', state.create.result.reason || '', 'info');
    } else {
      const outcome = draftOutcome(state.create.result);
      toast(outcome.title, outcome.description, outcome.tone);
    }
    await loadCore();
    if (session.currentRoute && session.currentRoute.name === 'compose') refreshCreatePanels();
  } catch (error) {
    state.create.running = false;
    state.create.error = error;
    clearCreateTimers();
    refreshCreatePanels();
    const info = describeError(error);
    toast('生成未完成', `${info.title}：${info.detail}${info.code ? `（${info.code}）` : ''}`, 'error');
  }
}

export { refreshCreatePanels, renderCreate, submitCreate };
