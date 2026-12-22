import { SETUP_STEP_IDS } from "./setup-paths.js";
import { SETUP_STEPS } from "./setup-guide-data.js";
import { session, state } from "./state.js";
import { api } from "./api.js";
import { describeError, toast } from "./feedback.js";
import { renderSetupWizard } from "./setup-wizard.js";
import { $, h, pageSkeleton } from "./dom.js";
import { routeParam } from "./router.js";
import { buildSetupCompleteCard, buildSetupHero, buildSetupLayout } from "./setup-guide.js";
import { renderSetupCheckSlot, runSetupSelfCheck } from "./setup-checks.js";

/* ==========================================================================
 * 13.5 首次配置教程 + 首次运行引导
 * ======================================================================== */
function emptySetupData() {
  const steps = {};
  for (const id of SETUP_STEP_IDS) steps[id] = false;
  return { version: 1, completed: false, completedAt: null, steps };
}

function normalizeSetupData(raw) {
  const base = emptySetupData();
  if (!raw || typeof raw !== 'object') return base;
  base.completed = raw.completed === true;
  base.completedAt = typeof raw.completedAt === 'string' && raw.completedAt !== '' ? raw.completedAt : null;
  const steps = raw.steps && typeof raw.steps === 'object' ? raw.steps : {};
  for (const id of SETUP_STEP_IDS) base.steps[id] = steps[id] === true;
  if (!base.completed) base.completedAt = null;
  return base;
}

function setupStepById(stepId) {
  return SETUP_STEPS.find((step) => step.id === stepId) || SETUP_STEPS[0];
}

function setupStepDone(stepId) {
  return Boolean(state.setup.data && state.setup.data.steps && state.setup.data.steps[stepId] === true);
}

function setupDoneCount() {
  if (!state.setup.data) return 0;
  return SETUP_STEP_IDS.filter((id) => state.setup.data.steps[id] === true).length;
}

function setupAllDone() {
  return setupDoneCount() >= SETUP_STEP_IDS.length;
}

async function loadSetupState({ quiet = true } = {}) {
  if (state.setup.loading) return state.setup.data;
  state.setup.loading = true;
  try {
    const raw = await api.setupState();
    state.setup.data = normalizeSetupData(raw);
    state.setup.available = true;
    state.setup.error = null;
  } catch (error) {
    state.setup.available = false;
    state.setup.error = error;
    if (!state.setup.data) state.setup.data = normalizeSetupData(null);
    if (!quiet) {
      const info = describeError(error);
      toast('配置进度接口不可用', `${info.title}：${info.detail}${info.code ? `（${info.code}）` : ''}`, 'warn');
    }
  } finally {
    state.setup.loading = false;
  }
  return state.setup.data;
}

function setupPersistErrorToast(error) {
  const info = describeError(error);
  toast('进度保存失败', `${info.title}：${info.detail}${info.code ? `（${info.code}）` : ''} · 勾选状态已回退，未伪造成功。`, 'error', { duration: 7000 });
}

async function toggleSetupStep(stepId, next) {
  if (state.setup.saving || !state.setup.data) return;
  if (!SETUP_STEP_IDS.includes(stepId)) return;
  const previous = {
    steps: { ...state.setup.data.steps },
    completed: state.setup.data.completed,
    completedAt: state.setup.data.completedAt,
  };
  state.setup.data.steps[stepId] = Boolean(next);
  if (!next) state.setup.data.completed = false;
  state.setup.saving = true;
  paintSetupPage();
  renderSetupWizard();
  try {
    const payload = { steps: { [stepId]: Boolean(next) } };
    if (!next && previous.completed) payload.completed = false;
    const saved = await api.saveSetupState(payload);
    state.setup.data = normalizeSetupData(saved);
    state.setup.available = true;
    state.setup.error = null;
    if (next) toast('已记录本步完成', `进度 ${setupDoneCount()}/${SETUP_STEP_IDS.length} 已写入 client/setup-state.json。`, 'success', { duration: 2600 });
  } catch (error) {
    state.setup.data = { ...state.setup.data, ...previous, steps: previous.steps };
    setupPersistErrorToast(error);
  } finally {
    state.setup.saving = false;
    paintSetupPage();
    renderSetupWizard();
  }
}

async function markSetupComplete() {
  if (state.setup.saving) return;
  if (!setupAllDone()) {
    toast('还有步骤没有勾选', `当前完成 ${setupDoneCount()}/${SETUP_STEP_IDS.length}，完成全部步骤后才能标记教程完成。`, 'warn');
    return;
  }
  state.setup.saving = true;
  paintSetupPage();
  renderSetupWizard();
  try {
    const saved = await api.saveSetupState({ completed: true });
    state.setup.data = normalizeSetupData(saved);
    state.setup.available = true;
    state.setup.error = null;
    state.setup.wizardIndex = SETUP_STEPS.length + 1;
    state.setup.sessionSkip = true;
    toast('配置教程已完成', '以后启动不会再自动弹出；可以随时从左侧「首次配置」重新打开。', 'success', { duration: 6000 });
  } catch (error) {
    setupPersistErrorToast(error);
  } finally {
    state.setup.saving = false;
    paintSetupPage();
    renderSetupWizard();
  }
}

function setupActiveStep() {
  const requested = state.setup.activeStep;
  if (requested && SETUP_STEP_IDS.includes(requested)) return setupStepById(requested);
  const firstUndone = SETUP_STEPS.find((step) => !setupStepDone(step.id));
  return firstUndone || SETUP_STEPS[0];
}

function selectSetupStep(stepId, { scroll = false } = {}) {
  if (!SETUP_STEP_IDS.includes(stepId)) return;
  state.setup.activeStep = stepId;
  try { history.replaceState(null, '', `#/setup/${encodeURIComponent(stepId)}`); } catch { /* 忽略 */ }
  paintSetupPage();
  if (scroll) {
    const target = $('.setup-step-detail');
    if (target && typeof target.scrollIntoView === 'function') target.scrollIntoView({ behavior: 'smooth', block: 'start' });
  }
}

function setupRouteStepId() {
  if (!session.currentRoute || session.currentRoute.name !== 'setup') return null;
  const param = routeParam(session.currentRoute, 0);
  return param && SETUP_STEP_IDS.includes(param) ? param : null;
}

function paintSetupPage() {
  if (!session.currentRoute || session.currentRoute.name !== 'setup') return;
  const page = $('#page');
  if (!page) return;
  const root = h('div', { class: 'page' });
  root.appendChild(buildSetupHero());
  if (state.setup.data && state.setup.data.completed) root.appendChild(buildSetupCompleteCard());
  root.appendChild(buildSetupLayout());
  page.replaceChildren(root);
  renderSetupCheckSlot();
}

async function renderSetup(token) {
  const page = $('#page');
  if (page.childElementCount === 0) page.appendChild(pageSkeleton());
  await loadSetupState({ quiet: true });
  if (token !== session.renderSeq) return;
  const routeStepId = setupRouteStepId();
  if (routeStepId) state.setup.activeStep = routeStepId;
  else if (state.setup.activeStep && !SETUP_STEP_IDS.includes(state.setup.activeStep)) state.setup.activeStep = null;
  paintSetupPage();
  if (state.setup.check.status === 'idle') runSetupSelfCheck();
}

export { loadSetupState, markSetupComplete, normalizeSetupData, renderSetup, selectSetupStep, setupActiveStep, setupAllDone, setupDoneCount, setupPersistErrorToast, setupStepById, setupStepDone, toggleSetupStep };
