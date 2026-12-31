import { $, adapterTone, badge, emptyState, h, icon, pageSkeleton, shortId, stateBadge, statusDot } from "./dom.js";
import { buildFailureNotice, loadCore } from "./snapshot.js";
import { session, state } from "./state.js";
import { buildErrorCard } from "./feedback.js";
import { refreshCurrent } from "./router.js";
import { buildSetupSelfCheckCard, runSetupSelfCheck } from "./setup-checks.js";
import { buildSetupErrorsCard } from "./setup-wizard.js";
import { channelText, countdownNode, fmtDateTime, fmtRelative, groupCounts, healthIssues, healthRows, modeText, taskById, textSnippet } from "./format.js";
import { ADAPTER_ZH, TASK_GROUPS } from "./labels.js";

async function renderDashboard(token) {
  const page = $('#page');
  const hadContent = page.childElementCount > 0;
  if (!hadContent) page.appendChild(pageSkeleton('dashboard'));
  const { errors, allFailed, readings } = await loadCore(token);
  if (token !== session.renderSeq) return;
  if (allFailed) {
    page.replaceChildren(h('div', { class: 'page' },
      buildErrorCard(errors[0], { onRetry: () => refreshCurrent(true), retryLabel: '重新连接' }),
    ));
    return;
  }
  const root = h('div', { class: 'page' });
  if (errors.length > 0) {
    const notice = buildFailureNotice(errors);
    if (notice) root.appendChild(notice);
  }
  root.appendChild(buildHero());
  const activity = h('section', { class: 'overview-section' },
    h('h2', {}, '任务与活动'),
    h('div', { class: 'activity-grid' }, buildRecentTasksCard(), buildDistributionCard()));
  const operations = h('section', { class: 'overview-section' },
    h('h2', {}, '运行与维护'),
    h('div', { class: 'operations-grid' }, buildHealthCard(), buildControlCard(), buildReminderCard()),
    h('div', { id: 'setup-check-slot' }, buildSetupSelfCheckCard()), buildSetupErrorsCard());
  root.append(activity, operations);
  page.replaceChildren(root);
  if (state.setup.check.status === 'idle') runSetupSelfCheck(readings);
}

function buildHero() {
  const health = state.health;
  const control = (state.status && state.status.control) || {};
  const pending = state.approvals.length;
  const killSwitch = control.killSwitch ?? (health && health.killSwitch) ?? false;
  const paused = control.paused ?? (health && health.paused) ?? false;
  const issues = healthIssues(health);
  const groups = groupCounts(state.tasks);
  let title = '可以开始创作';
  let detail = '生成草稿后，可在待审批页核对正文和配图。';
  if (killSwitch) {
    title = '紧急停止已启用';
    detail = '创作与发表已暂停，可在设置中的「发表与调度」查看控制状态。';
  } else if (paused) {
    title = '创作已暂停';
    detail = '恢复运行后，系统会继续处理任务。';
  } else if (!health || !health.ok) {
    title = health ? '运行状态异常' : '暂时无法读取运行状态';
    detail = '下方「运行与维护」可查看各服务的连接情况。';
  } else if (pending) {
    title = `有 ${pending} 条草稿待审批`;
    detail = '核对正文和配图后，可批准草稿或退回修改。';
  } else if (issues.length) {
    title = `${issues.length} 项能力未就绪`;
    detail = `待处理：${issues.join('、')}。`;
  } else if (groups.approved) {
    detail = `有 ${groups.approved} 条草稿已批准，可在任务页查看进度。`;
  }
  const tone = killSwitch || (health && !health.ok) ? 'error' : paused || !health || issues.length ? 'warn' : 'ok';
  return h('section', { class: 'hero' },
    h('div', { class: 'hero-main' },
      h('div', { class: 'hero-eyebrow' }, statusDot(tone), '运行状态'),
      h('h2', { class: 'hero-title' }, title),
      h('p', { class: 'hero-desc' }, detail),
    ),
    h('div', { class: 'hero-actions' },
      h('a', { class: 'btn btn-primary btn-lg', href: '#/compose' }, icon('spark', 17), '生成草稿'),
      h('a', { class: 'btn btn-outline btn-lg', href: '#/approvals' },
        icon('inbox', 16),
        '查看待审批',
        pending > 0 ? h('span', { class: 'hero-count' }, String(pending)) : null,
      ),
    ),
  );
}

function buildHealthCard() {
  const health = state.health || {};
  const adapters = healthRows(health);
  const list = h('div', { class: 'health-list' });
  for (const adapter of adapters) {
    const tone = adapterTone(adapter.status);
    list.appendChild(h('div', { class: 'health-row' },
      h('span', { class: `hr-dot ${tone}` }),
      h('span', { class: 'hr-name' }, adapter.name),
      h('span', { class: 'hr-state' }, ADAPTER_ZH[adapter.status] || adapter.status || '未知'),
      h('span', { class: 'hr-msg', title: adapter.message }, adapter.message || '状态未知'),
    ));
  }
  return h('section', { class: 'card' },
    h('div', { class: 'card-head' },
      h('div', {}, h('h3', { class: 'card-title' }, icon('shield'), '系统健康'), h('p', { class: 'card-sub' }, '各能力适配器的实时状态')),
      h('span', { class: `badge badge-${health.ok ? 'ok' : 'warn'}` }, h('span', { class: 'dot' }), health.ok ? '整体可用' : '整体降级'),
    ),
    h('div', { class: 'card-body tight' }, list),
  );
}

function buildControlCard() {
  const control = (state.status && state.status.control) || {};
  const health = state.health || {};
  const mode = control.publishMode || health.publishMode || '';
  const rows = [
    { icon: 'shield', name: '发布模式', value: modeText(mode), tone: mode === 'PREPARE_ONLY' ? 'primary' : 'info' },
    { icon: 'pause', name: '暂停状态', value: control.paused ? '已暂停' : '未暂停', tone: control.paused ? 'warn' : 'ok' },
    { icon: 'power', name: 'Kill Switch', value: control.killSwitch ? '已启用' : '关闭', tone: control.killSwitch ? 'danger' : 'ok' },
    { icon: 'calendar', name: '自主调度', value: control.scheduleEnabled ? '已启用' : '未启用', tone: control.scheduleEnabled ? 'ok' : 'muted' },
    { icon: 'user', name: '所有者通道', value: channelText(control.ownerChannel), tone: 'info' },
    { icon: 'inbox', name: '待审批', value: `${state.approvals.length} 条`, tone: state.approvals.length ? 'warn' : 'muted' },
  ];
  const list = h('div', { class: 'kv-list' });
  for (const row of rows) {
    list.appendChild(h('div', { class: 'kv-row' },
      h('span', { class: 'kv-name' }, icon(row.icon, 14), row.name),
      h('span', { class: 'kv-value' }, badge(row.value, row.tone, row.tone !== 'muted')),
    ));
  }
  return h('section', { class: 'card' },
    h('div', { class: 'card-head' },
      h('div', {}, h('h3', { class: 'card-title' }, icon('pause'), '控制状态'), h('p', { class: 'card-sub' }, '暂停 / 调度 / 所有者通道')),
      h('a', { class: 'card-link', href: '#/settings', onClick: () => { state.settingsGroup = 'publishing'; } }, '去设置', icon('arrow-right', 12)),
    ),
    h('div', { class: 'card-body tight' }, list),
  );
}

function buildDistributionCard() {
  const groups = groupCounts(state.tasks);
  const total = state.tasks.length;
  const activeGroups = TASK_GROUPS.map((group) => ({ ...group, count: groups[group.key] || 0 })).filter((group) => group.count > 0);
  const donut = h('div', { class: 'donut' },
    h('div', { class: 'donut-center' }, h('strong', {}, String(total)), h('span', {}, '任务')),
  );
  if (total > 0) {
    let accumulated = 0;
    const segments = [];
    for (const group of activeGroups) {
      const from = (accumulated / total) * 360;
      accumulated += group.count;
      const to = (accumulated / total) * 360;
      segments.push(`${group.color} ${from.toFixed(2)}deg ${to.toFixed(2)}deg`);
    }
    if (segments.length > 0) donut.style.background = `conic-gradient(from -90deg, ${segments.join(', ')})`;
  }
  const legend = h('div', { class: 'legend' });
  for (const group of TASK_GROUPS) {
    const count = groups[group.key] || 0;
    const percent = total > 0 ? (count / total) * 100 : 0;
    legend.appendChild(h('div', { class: 'legend-item' },
      h('div', { class: 'legend-top' },
        h('span', { class: 'legend-dot', style: { background: group.color } }),
        h('span', {}, group.label),
        h('span', { class: 'legend-count' }, String(count)),
      ),
      h('div', { class: 'legend-bar' }, h('i', { style: { width: `${percent}%`, background: group.color } })),
    ));
  }
  return h('section', { class: 'card' },
    h('div', { class: 'card-head' },
      h('div', {}, h('h3', { class: 'card-title' }, icon('trend'), '任务分布'), h('p', { class: 'card-sub' }, `共 ${total} 个任务 · 按状态聚合`)),
      h('a', { class: 'card-link', href: '#/tasks' }, '全部任务', icon('arrow-right', 12)),
    ),
    h('div', { class: 'card-body' }, h('div', { class: 'donut-wrap' }, donut, legend)),
  );
}

function buildRecentTasksCard() {
  const sorted = [...state.tasks]
    .filter((item) => item && item.task)
    .sort((a, b) => new Date(b.task.updatedAt || 0) - new Date(a.task.updatedAt || 0))
    .slice(0, 5);
  const body = h('div', { class: 'card-body tight' });
  if (sorted.length === 0) {
    body.appendChild(emptyState({
      iconName: 'layers',
      title: '还没有任务',
      text: '去创作页生成第一条草稿；通过审核后会自动进入待审批。',
      action: h('a', { class: 'btn btn-primary btn-sm', href: '#/compose' }, icon('spark', 14), '开始创作'),
    }));
  } else {
    const list = h('div', { class: 'list' });
    for (const item of sorted) {
      const task = item.task;
      const topic = (item.idea && item.idea.topic) || (item.draft && textSnippet(item.draft.text, 40)) || '未命名任务';
      list.appendChild(h('a', { class: 'task-row', href: `#/tasks/${encodeURIComponent(task.taskId)}` },
        stateBadge(task.state),
        h('div', { class: 'task-main' },
          h('div', { class: 'task-topic', title: topic }, topic),
          h('div', { class: 'task-sub' },
            h('span', {}, item.draft ? `v${item.draft.version} · ${textSnippet(item.draft.tone, 24)}` : '暂无草稿'),
          ),
        ),
        h('span', { class: 'task-time', title: fmtDateTime(task.updatedAt) }, fmtRelative(task.updatedAt)),
      ));
    }
    body.appendChild(list);
  }
  return h('section', { class: 'card' },
    h('div', { class: 'card-head' },
      h('div', {}, h('h3', { class: 'card-title' }, icon('layers'), '最近任务'), h('p', { class: 'card-sub' }, '按最近更新时间排序')),
      h('a', { class: 'card-link', href: '#/tasks' }, '查看全部', icon('arrow-right', 12)),
    ),
    body,
  );
}

function buildReminderCard() {
  const pending = [...state.approvals].sort((a, b) => new Date(b.createdAt || 0) - new Date(a.createdAt || 0));
  const first = pending[0];
  if (!first) {
    return h('section', { class: 'card' },
      h('div', { class: 'card-head' }, h('div', {}, h('h3', { class: 'card-title' }, icon('inbox'), '待审批提醒'))),
      h('div', { class: 'card-body' }, emptyState({
        iconName: 'shield',
        title: '所有内容都已处理',
        text: '当前没有待审批内容。新草稿通过审核后，会在这里提醒你核对。',
      })),
    );
  }
  const summary = taskById(first.taskId);
  const text = (summary && summary.draft && summary.draft.text) || '';
  return h('section', { class: 'card' },
    h('div', { class: 'card-head' },
      h('div', {}, h('h3', { class: 'card-title' }, icon('inbox'), '待审批提醒'), h('p', { class: 'card-sub' }, `还有 ${pending.length} 条内容等待核对`)),
    ),
    h('div', { class: 'card-body' },
      h('div', { class: 'reminder' },
        h('div', { class: 'reminder-top' },
          h('div', { class: 'reminder-icon' }, icon('alert', 18)),
          h('div', { style: { minWidth: '0' } },
            h('h4', { class: 'reminder-title' }, '有一条内容已锁定，等待你批准'),
            h('p', { class: 'reminder-text' }, textSnippet(text, 96) || `审批 ${shortId(first.approvalId, 14)} 等待处理`),
          ),
        ),
        h('div', { class: 'reminder-meta' },
          h('span', { class: 'mono' }, shortId(first.approvalId, 16)),
          h('span', {}, '剩余'),
          countdownNode(first.expiresAt),
        ),
        h('div', { class: 'reminder-actions' },
          h('a', { class: 'btn btn-primary btn-sm', href: '#/approvals' }, icon('inbox', 14), '查看并核对'),
          h('a', { class: 'btn btn-ghost btn-sm', href: `#/tasks/${encodeURIComponent(first.taskId)}` }, '任务详情'),
        ),
      ),
    ),
  );
}

export { renderDashboard };
