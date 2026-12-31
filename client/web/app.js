import { session, state } from "./modules/state.js";
import { applyRoute, parseRoute, refreshCurrent, startPolling, stopPolling } from "./modules/router.js";
import { closeSetupWizard, maybeAutoOpenSetupWizard, setupWizardTrapFocus } from "./modules/setup-wizard.js";
import { POLLABLE } from "./modules/routes.js";
import { $, h } from "./modules/dom.js";
import { updateCountdownNode } from "./modules/format.js";
import { loadFirstRunInfo, maybeOpenFirstRunWelcome } from "./modules/first-run.js";
import { loadSetupState } from "./modules/setup-progress.js";
import { loadClientInfo, loadCore, loadHeader } from "./modules/snapshot.js";
import { api } from "./modules/api.js";
import { SETUP_DSH_PYTHON, SETUP_PROFILE_PATCH, SETUP_ROOT } from "./modules/setup-paths.js";
import { SETUP_STEPS } from "./modules/setup-guide-data.js";
import { buildErrorCard } from "./modules/feedback.js";
import { setConnection } from "./modules/chrome.js";

function bindGlobalEvents() {
  window.addEventListener('hashchange', () => {
    if (state.exited) return;
    const route = parseRoute();
    if (session.currentRoute && route.name === session.currentRoute.name && route.params.join('/') === session.currentRoute.params.join('/')) return;
    applyRoute(route);
  });

  document.addEventListener('keydown', (event) => {
    // 首次配置向导优先响应 Esc / Tab（它不是通用 Modal）
    if (state.setup.wizardOpen) {
      if (event.key === 'Escape') {
        event.preventDefault();
        closeSetupWizard({ skipped: true });
        return;
      }
      if (event.key === 'Tab') {
        setupWizardTrapFocus(event);
        return;
      }
      return;
    }
    if (!session.activeModal) return;
    if (event.key === 'Escape') {
      event.preventDefault();
      session.activeModal.close();
      return;
    }
    if (event.key === 'Tab') session.activeModal.trapFocus(event);
  });

  document.addEventListener('visibilitychange', () => {
    if (!session.currentRoute || state.exited) return;
    if (document.hidden) {
      stopPolling();
    } else {
      if (POLLABLE.has(session.currentRoute.name)) {
        startPolling();
        refreshCurrent(false);
      }
      if (session.heartbeat.activated) ping();
    }
  });

  const refreshBtn = $('#refresh-btn');
  if (refreshBtn) {
    refreshBtn.addEventListener('click', () => {
      if (state.exited) return;
      refreshCurrent(true, { discardSettings: true });
    });
  }

  window.addEventListener('pointerdown', activateHeartbeat, { passive: true });
  window.addEventListener('keydown', activateHeartbeat);
}

/**
 * 心跳：server.py 在浏览器心跳停止后自动退出，避免遗留后台进程。
 * 只在用户第一次交互后启动，避免纯自动化截图/预览误触发自动退出。
 */
function activateHeartbeat() {
  if (session.heartbeat.activated || state.exited) return;
  session.heartbeat.activated = true;
  ping();
  session.heartbeat.timer = window.setInterval(() => {
    if (state.exited) {
      window.clearInterval(session.heartbeat.timer);
      return;
    }
    // 无论页面是否可见都保持心跳：服务端在心跳停止 60s 后自动退出，
    // 隐藏/最小化窗口时仍需证明浏览器还开着。
    ping();
  }, 20000);
}

async function ping() {
  try {
    await fetch('/api/client/ping', { cache: 'no-store', credentials: 'same-origin' });
  } catch {
    // 心跳失败不影响业务；连接状态由业务请求负责。
  }
}

function startCountdownTicker() {
  if (session.countdownTimer !== null) window.clearInterval(session.countdownTimer);
  session.countdownTimer = window.setInterval(() => {
    document.querySelectorAll('.countdown[data-expires]').forEach((node) => updateCountdownNode(node));
  }, 1000);
}

async function discoverGuidePaths() {
  try {
    const detected=await api.discovery();
    const pluginRoot=detected.activePlugin?.packageRoot||(detected.plugins?.length===1?detected.plugins[0].path:null);
    const pythonPath=(detected.dsh||[]).find(x=>x.pythonPath)?.pythonPath;
    const patches=detected.profiles||[];
    const replacements=[[SETUP_ROOT,pluginRoot],[SETUP_DSH_PYTHON,pythonPath],
      [SETUP_PROFILE_PATCH,patches.length===1?patches[0].patchPath:null]];
    const replaceText=value=>{
      if(Array.isArray(value))return value.map(replaceText);
      if(value&&typeof value==='object') {for(const key of Object.keys(value))value[key]=replaceText(value[key]);return value;}
      if(typeof value==='string')for(const [before,after] of replacements)if(after)value=value.split(before).join(after);
      return value;
    };
    SETUP_STEPS.forEach(replaceText);
  } catch { /* Discovery is optional; the tutorial remains readable offline. */ }
}

async function boot() {
  bindGlobalEvents();
  startCountdownTicker();
  // run_server 首次启动会在 URL 带 ?firstrun=1（前端 hash 路由不受影响），仅作显式标记。
  try { state.firstrun.urlMarker = new URLSearchParams(location.search).get('firstrun') === '1'; } catch { state.firstrun.urlMarker = false; }
  const route = parseRoute();
  // Start the visible route first. Diagnostics run independently of the initial paint.
  const info = loadClientInfo();
  const setup = route.name === 'setup' ? Promise.resolve() : loadSetupState({ quiet: true });
  if (route.name === 'setup') await discoverGuidePaths();
  if (route.name === 'compose') await loadCore();
  if (!session.currentRoute) {
    const shown = applyRoute(route);
    if (['settings', 'history'].includes(route.name)) void loadHeader(session.renderSeq);
    await shown;
  }
  const welcome = loadFirstRunInfo();
  const guide = route.name === 'setup' ? null : discoverGuidePaths();
  await Promise.allSettled([info, setup, welcome, guide]);
  if (state.exited || session.currentRoute?.name !== 'dashboard') return;
  const firstRunShown = maybeOpenFirstRunWelcome();
  if (!firstRunShown) maybeAutoOpenSetupWizard();
}

boot().catch((error) => {
  console.error('客户端启动失败', error);
  const page = $('#page');
  if (page) {
    page.replaceChildren(h('div', { class: 'page' }, buildErrorCard(error, { onRetry: () => location.reload(), retryLabel: '重新加载' })));
  }
  setConnection('error', '启动失败');
});
