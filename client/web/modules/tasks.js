import { $, emptyState, h, icon, pageSkeleton, shortId, stateBadge } from "./dom.js";
import { buildFailureNotice, loadCore } from "./snapshot.js";
import { session, state } from "./state.js";
import { buildErrorCard } from "./feedback.js";
import { refreshCurrent, routeParam } from "./router.js";
import { fmtDateTime, fmtRelative, textSnippet } from "./format.js";
import { api } from "./api.js";
import { buildTaskDetail } from "./task-detail.js";

let tasksUI = null;

const TASK_FILTERS = [
  { key: 'all', label: '全部', match: () => true },
  { key: 'approval', label: '待审批', match: (stateValue) => stateValue === 'READY_FOR_APPROVAL' },
  { key: 'approved', label: '待执行', match: (stateValue) => stateValue === 'APPROVED' },
  { key: 'prepared', label: '已准备', match: (stateValue) => ['PREPARED', 'PREPARING', 'QUEUED'].includes(stateValue) },
  { key: 'failed', label: '失败 / 异常', match: (stateValue) => ['FAILED', 'UNCERTAIN', 'EXPIRED'].includes(stateValue) },
  { key: 'published', label: '已发表', match: (stateValue) => stateValue === 'PUBLISHED' },
];

async function renderTasks(token) {
  const page = $('#page');
  const hadContent = page.childElementCount > 0;
  if (!hadContent) page.appendChild(pageSkeleton());
  const { errors, failed, allFailed } = await loadCore();
  if (token !== session.renderSeq) return;
  if (allFailed) {
    page.replaceChildren(h('div', { class: 'page' }, buildErrorCard(errors[0], { onRetry: () => refreshCurrent(true), retryLabel: '重新连接' })));
    return;
  }
  const routeTaskId = routeParam(state.route, 0);
  if (routeTaskId) state.taskSel = routeTaskId;
  const tasks = [...state.tasks].filter((item) => item && item.task)
    .sort((a, b) => new Date(b.task.updatedAt || 0) - new Date(a.task.updatedAt || 0));
  const filter = TASK_FILTERS.find((item) => item.key === state.taskFilter) || TASK_FILTERS[0];
  const filtered = tasks.filter((item) => filter.match(item.task.state));
  if (!state.taskSel || !tasks.some((item) => item.task.taskId === state.taskSel)) {
    const preferred = filtered[0] || tasks[0];
    state.taskSel = preferred ? preferred.task.taskId : null;
  }

  const root = h('div', { class: 'page' });
  if (errors.length > 0) {
    const notice = buildFailureNotice(errors);
    if (notice) root.appendChild(notice);
  }
  const toolbar = h('div', { class: 'toolbar' });
  const chips = h('div', { class: 'chips' });
  for (const filterItem of TASK_FILTERS) {
    const count = tasks.filter((item) => filterItem.match(item.task.state)).length;
    const chip = h('button', { class: `chip${filterItem.key === state.taskFilter ? ' active' : ''}`, type: 'button' },
      filterItem.label,
      h('span', { class: 'chip-count' }, String(count)),
    );
    chip.addEventListener('click', () => {
      state.taskFilter = filterItem.key;
      renderTaskList();
      renderTaskToolbarCounts();
    });
    chips.appendChild(chip);
  }
  toolbar.append(chips, h('span', { class: 'toolbar-hint', id: 'task-toolbar-hint' }, ''));
  root.appendChild(toolbar);

  const layout = h('div', { class: 'tasks-layout' });
  const listCard = h('section', { class: 'card' });
  listCard.appendChild(h('div', { class: 'card-head' },
    h('div', {}, h('h3', { class: 'card-title' }, icon('layers'), '任务列表'), h('p', { class: 'card-sub', id: 'task-list-sub' }, '')),
    h('button', { class: 'btn btn-ghost btn-sm', type: 'button', onclick: () => refreshCurrent(true) }, icon('refresh', 14), '刷新'),
  ));
  const listHost = h('div', { class: 'task-list', id: 'task-list' });
  listCard.appendChild(listHost);
  layout.appendChild(listCard);

  const detailHost = h('div', { id: 'task-detail' });
  layout.appendChild(detailHost);
  root.appendChild(layout);
  page.replaceChildren(root);

  tasksUI = { listHost, detailHost, tasks, filtered };
  renderTaskList();
  renderTaskToolbarCounts();
  if (failed.tasks && tasks.length === 0) {
    tasksUI.listHost.replaceChildren(buildErrorCard(errors[0], { onRetry: () => refreshCurrent(true) }));
    detailHost.replaceChildren(buildErrorCard(errors[0], { onRetry: () => refreshCurrent(true) }));
    return;
  }
  if (state.taskSel) {
    try { history.replaceState(null, '', `#/tasks/${encodeURIComponent(state.taskSel)}`); } catch { /* 忽略 */ }
    await renderTaskDetail(detailHost, state.taskSel);
  } else {
    detailHost.appendChild(h('section', { class: 'card' }, h('div', { class: 'card-body' }, emptyState({
      iconName: 'layers',
      title: '还没有任务',
      text: '去创作页生成第一条草稿；生成后会在这里看到状态时间线。',
      action: h('a', { class: 'btn btn-primary btn-sm', href: '#/compose' }, icon('spark', 14), '去创作'),
    }))));
  }
}

function renderTaskList() {
  if (!tasksUI) return;
  const filter = TASK_FILTERS.find((item) => item.key === state.taskFilter) || TASK_FILTERS[0];
  const filtered = tasksUI.tasks.filter((item) => filter.match(item.task.state));
  tasksUI.filtered = filtered;
  const host = tasksUI.listHost;
  host.replaceChildren();
  if (filtered.length === 0) {
    host.appendChild(emptyState({ iconName: 'layers', title: '这个筛选下没有任务', text: '切换筛选条件，或去创作页生成一条新内容。' }));
    return;
  }
  for (const item of filtered) {
    const task = item.task;
    const topic = (item.idea && item.idea.topic) || (item.draft && textSnippet(item.draft.text, 40)) || '未命名任务';
    const selected = state.taskSel === task.taskId;
    const node = h('button', { class: `task-item${selected ? ' selected' : ''}`, type: 'button', 'aria-pressed': selected ? 'true' : 'false' },
      h('div', { class: 'task-item-top' },
        stateBadge(task.state),
        h('span', { class: 'task-item-sub', title: fmtDateTime(task.updatedAt) }, fmtRelative(task.updatedAt)),
      ),
      h('div', { class: 'task-item-title', title: topic }, topic),
      h('div', { class: 'task-item-sub' },
        h('span', { class: 'mono' }, shortId(task.taskId, 16)),
        h('span', {}, item.approval ? `审批 ${shortId(item.approval.approvalId, 10)}` : '无审批'),
      ),
    );
    node.addEventListener('click', () => selectTask(task.taskId));
    host.appendChild(node);
  }
}

function renderTaskToolbarCounts() {
  const hint = $('#task-toolbar-hint');
  if (hint) hint.textContent = `共 ${state.tasks.length} 个任务 · 每 15 秒自动刷新 · 页面隐藏时暂停`;
  const sub = $('#task-list-sub');
  if (sub) {
    const filter = TASK_FILTERS.find((item) => item.key === state.taskFilter) || TASK_FILTERS[0];
    sub.textContent = `${filter.label} · ${tasksUI ? tasksUI.filtered.length : 0} 个`;
  }
  document.querySelectorAll('.chip').forEach((chip, index) => {
    const filterItem = TASK_FILTERS[index];
    if (filterItem) chip.classList.toggle('active', filterItem.key === state.taskFilter);
  });
}

function selectTask(taskId) {
  state.taskSel = taskId;
  try { history.replaceState(null, '', `#/tasks/${encodeURIComponent(taskId)}`); } catch { /* 忽略 */ }
  document.querySelectorAll('.task-item').forEach((node) => {
    const active = node.querySelector('.task-item-sub .mono') && node.querySelector('.task-item-sub .mono').textContent === shortId(taskId, 16);
    node.classList.toggle('selected', Boolean(active));
    node.setAttribute('aria-pressed', active ? 'true' : 'false');
  });
  if (!tasksUI) return;
  tasksUI.detailHost.replaceChildren(h('section', { class: 'card' }, h('div', { class: 'card-body' },
    h('div', { class: 'skeleton sk-line w40 lg' }),
    h('div', { class: 'skeleton sk-block' }),
    h('div', { class: 'skeleton sk-block', style: { height: '180px' } }),
  )));
  renderTaskDetail(tasksUI.detailHost, taskId);
}

async function renderTaskDetail(host, taskId) {
  let detail = null;
  let detailError = null;
  try {
    detail = await api.task(taskId);
  } catch (error) {
    detailError = error;
  }
  if (state.taskSel !== taskId || !host.isConnected) return;
  host.replaceChildren();
  if (detailError) {
    host.appendChild(buildErrorCard(detailError, { onRetry: () => renderTaskDetail(host, taskId) }));
    return;
  }
  host.appendChild(buildTaskDetail(detail));
}

export { renderTasks };
