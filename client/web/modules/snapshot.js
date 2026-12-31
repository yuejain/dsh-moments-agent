import { api } from "./api.js";
import { session, state } from "./state.js";
import { describeError, isConnError } from "./feedback.js";
import { setBanner, setConnection, updateChromeData } from "./chrome.js";
import { $, h, icon } from "./dom.js";
import { refreshCurrent } from "./router.js";

async function readWorkspace() {
  try {
    const { health, status, tasks } = await api.workspace();
    if (health && Array.isArray(status?.pendingApprovals) && Array.isArray(tasks)) {
      return [health, status, tasks, status.pendingApprovals].map(value => ({ status: 'fulfilled', value }));
    }
  } catch (error) {
    // Older hosts have no workspace route. Preserve partial results on server failures.
    if (error.status !== 404 && error.kind !== 'server') {
      return Array.from({ length: 4 }, () => ({ status: 'rejected', reason: error }));
    }
  }
  return Promise.allSettled([api.health(), api.status(), api.tasks(100), api.approvals()]);
}

async function loadCore(token = session.renderSeq) {
  const results = await readWorkspace();
  if (token !== session.renderSeq) return { stale: true };
  const errors = [];
  const failed = { health: false, status: false, tasks: false, approvals: false };
  const [healthResult, statusResult, tasksResult, approvalsResult] = results;
  if (healthResult.status === 'fulfilled' && healthResult.value) state.health = healthResult.value;
  else if (healthResult.status === 'rejected') { errors.push(healthResult.reason); failed.health = true; }
  if (statusResult.status === 'fulfilled' && statusResult.value) state.status = statusResult.value;
  else if (statusResult.status === 'rejected') { errors.push(statusResult.reason); failed.status = true; }
  if (tasksResult.status === 'fulfilled' && Array.isArray(tasksResult.value)) state.tasks = tasksResult.value;
  else if (tasksResult.status === 'rejected') { errors.push(tasksResult.reason); failed.tasks = true; }
  if (approvalsResult.status === 'fulfilled' && Array.isArray(approvalsResult.value)) state.approvals = approvalsResult.value;
  else if (approvalsResult.status === 'rejected') { errors.push(approvalsResult.reason); failed.approvals = true; }

  state.lastSyncAt = Date.now();
  const connError = errors.find(isConnError) || null;
  if (connError) {
    setBanner(connError);
    const info = describeError(connError);
    setConnection('error', info.title);
  } else if (errors.length > 0) {
    setBanner(null);
    setConnection('warn', '部分数据异常');
  } else {
    setBanner(null);
    setConnection('ok', '已连接');
  }
  updateChromeData();
  const allFailed = results.every((item) => item.status === 'rejected');
  return { errors, failed, allFailed, readings: { health: healthResult, status: statusResult } };
}

/** 页面级刷新失败提示：明确说明可能展示的是旧数据，不隐藏错误。 */
function buildFailureNotice(errors) {
  if (!Array.isArray(errors) || errors.length === 0) return null;
  const first = errors[0];
  const info = describeError(first);
  return h('div', { class: `banner${info.warn ? ' warn' : ''}`, style: { margin: '0' } },
    icon('alert', 16),
    h('div', { class: 'banner-text' },
      h('div', { class: 'banner-title' }, `数据刷新失败：${info.title}`),
      h('div', { class: 'banner-detail' }, `${info.detail}${info.code ? `（${info.code}）` : ''} · 页面可能显示上次成功加载的数据。`),
    ),
    h('div', { class: 'banner-actions' },
      h('button', { class: 'btn btn-outline btn-sm', type: 'button', onclick: () => refreshCurrent(true) }, icon('refresh'), '重试'),
    ),
  );
}

// Deep links that only need the top bar should not load the task history.
async function loadHeader(token) {
  try {
    const current = await api.status();
    if (token !== session.renderSeq) return;
    state.status = current;
    if (Array.isArray(current?.pendingApprovals)) state.approvals = current.pendingApprovals;
    updateChromeData();
  } catch (error) {
    if (token === session.renderSeq && isConnError(error)) setBanner(error);
  }
}

async function loadClientInfo() {
  try {
    const info = await api.clientInfo();
    if (!info) return;
    state.client = info;
    const version = $('#side-version');
    if (version) version.textContent = String(info.version || '—');
    return info;
  } catch {
    // 客户端元信息失败不阻塞业务页面；连接状态由业务请求决定。
  }
}

export { buildFailureNotice, loadClientInfo, loadCore, loadHeader };
