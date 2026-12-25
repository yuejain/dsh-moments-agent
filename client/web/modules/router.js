import { POLLABLE, POLL_INTERVAL_MS, ROUTES } from "./routes.js";
import { session, state } from "./state.js";
import { refreshButtonSpin, setChrome } from "./chrome.js";
import { $, h } from "./dom.js";
import { renderCreate } from "./compose.js";
import { renderSetup } from "./setup-progress.js";
import { renderApprovals } from "./approvals.js";
import { renderTasks } from "./tasks.js";
import { renderHistory } from "./history.js";
import { renderSettings } from "./settings.js";
import { renderDashboard } from "./overview.js";
import { buildErrorCard, toast } from "./feedback.js";

function parseRoute() {
  const raw = String(location.hash || '').replace(/^#\/?/, '');
  const parts = raw.split('/').filter(Boolean);
  const rawName = parts[0] || 'dashboard';
  // 兼容旧链接：#/create 与 #/compose 等价
  const name = ROUTES[rawName] ? rawName : rawName === 'create' ? 'compose' : 'dashboard';
  return { name, params: parts.slice(1) };
}

function routeParam(route, index = 0) {
  if (!route || !route.params) return null;
  const value = route.params[index];
  if (!value) return null;
  try { return decodeURIComponent(value); } catch { return value; }
}

async function applyRoute(route, { silent = false } = {}) {
  if (state.exited) return;
  const token = ++session.renderSeq;
  session.currentRoute = route;
  state.route = route;
  setChrome(route);
  if (!silent) {
    stopPolling();
    const page = $('#page');
    if (page) {
      page.classList.remove('page-enter');
      page.replaceChildren();
      page.scrollTop = 0;
      // 仅页面切换时播放一次进入动画，15s 静默刷新不闪烁
      void page.offsetWidth;
      page.classList.add('page-enter');
      window.setTimeout(() => { if (page.isConnected) page.classList.remove('page-enter'); }, 420);
    }
    refreshButtonSpin(true);
  }
  try {
    if (route.name === 'compose') await renderCreate(token);
    else if (route.name === 'setup') await renderSetup(token);
    else if (route.name === 'approvals') await renderApprovals(token);
    else if (route.name === 'tasks') await renderTasks(token);
    else if (route.name === 'history') await renderHistory(token);
    else if (route.name === 'settings') await renderSettings(token);
    else await renderDashboard(token);
  } catch (error) {
    if (token !== session.renderSeq) return;
    const page = $('#page');
    if (page) page.replaceChildren(h('div', { class: 'page' }, buildErrorCard(error, { onRetry: () => refreshCurrent(true) })));
  } finally {
    if (token === session.renderSeq) {
      refreshButtonSpin(false);
      if (POLLABLE.has(route.name) && !state.exited) startPolling();
    }
  }
}

function startPolling() {
  stopPolling();
  session.pollTimer = window.setInterval(() => {
    if (document.visibilityState === 'visible' && session.currentRoute && !state.exited) refreshCurrent(false);
  }, POLL_INTERVAL_MS);
}

function stopPolling() {
  if (session.pollTimer !== null) {
    window.clearInterval(session.pollTimer);
    session.pollTimer = null;
  }
}

function hasSettingsEdits() {
  return state.automationDirty || state.clientSettingsDirty || state.personaDirty || state.writingSkillsDirty ||
    !!document.querySelector('#text-model-settings[data-dirty="true"]');
}

function discardSettingsEdits() {
  state.automationDraft = null; state.automationDirty = false;
  state.settingsForm = { baseUrl: '', tokenFile: '', dataDir: '' }; state.clientSettingsDirty = false;
  state.personaDraft = null; state.personaDirty = false; state.writingSkillsDirty = false; state.writingSkillsDraft = null;
}

function settingsEqual(left, right) {
  if (Object.is(left, right)) return true;
  if (!left || !right || typeof left !== 'object' || typeof right !== 'object') return false;
  if (Array.isArray(left) !== Array.isArray(right)) return false;
  const keys = Object.keys(left).sort();
  return keys.length === Object.keys(right).length && keys.every((key) =>
    Object.prototype.hasOwnProperty.call(right, key) && settingsEqual(left[key], right[key]));
}

async function saveAndReadBack(write, read, matches) {
  if (session.settingsWritePromise) throw new Error('另一个设置正在保存，请稍后重试');
  ++session.renderSeq;
  session.settingsWritePromise = (async () => {
    const result = await write();
    const saved = await read();
    if (!matches(saved, result)) throw new Error('保存后的读回值不一致，请重新读取核对；未报告保存成功');
    return { saved, result };
  })();
  try { return await session.settingsWritePromise; }
  finally { session.settingsWritePromise = null; refreshButtonSpin(false); }
}

async function refreshCurrent(manual = false, { discardSettings = false } = {}) {
  if (state.exited) return;
  if (session.settingsWritePromise) {
    if (!manual) return;
    await session.settingsWritePromise.catch(() => {});
  }
  if (!manual && session.currentRoute?.name === 'settings' && hasSettingsEdits()) return;
  if (discardSettings && session.currentRoute?.name === 'settings') discardSettingsEdits();
  if (manual) {
    refreshButtonSpin(true);
    if (session.currentRoute && session.currentRoute.name === 'compose' && state.create.running) {
      toast('创作进行中', '一键创作仍在执行，请等待结果返回。', 'info');
      refreshButtonSpin(false);
      return;
    }
  }
  if (session.refreshPromise) {
    if (manual) {
      session.refreshAgain = true; session.refreshManualQueued = true;
      ++session.renderSeq; // A pre-save response must not overwrite newly saved settings.
    }
    return session.refreshPromise;
  }
  session.refreshPromise = (async () => {
    do {
      const explicit = manual || session.refreshManualQueued;
      session.refreshAgain = false; session.refreshManualQueued = false;
      session.applying = true;
      if (explicit) refreshButtonSpin(true);
      try { await applyRoute(parseRoute(), { silent: true }); }
      finally { session.applying = false; refreshButtonSpin(false); }
    } while (session.refreshAgain && !state.exited);
  })().finally(() => { session.refreshPromise = null; });
  return session.refreshPromise;
}

export { applyRoute, parseRoute, refreshCurrent, routeParam, saveAndReadBack, settingsEqual, startPolling, stopPolling };
