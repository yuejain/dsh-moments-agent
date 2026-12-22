import { STATE_ZH, TERMINAL_STATES } from "./labels.js";
import { state } from "./state.js";
import { badge, h, icon, stateBadge } from "./dom.js";
import { fmtDateTime, fmtRelative, textSnippet } from "./format.js";
import { buildAssetsSection, buildAttemptsSection, buildDraftSection, buildIdeaSection, buildImageTasksSection, buildTaskApprovalsSection, buildTechnicalSection, buildTimelineSection } from "./task-sections.js";
import { openCancelModal, openComposeTaskModal, openPrepareModal, openPublishModal, openRequestApprovalModal, openReviewTaskModal, openVerifyModal } from "./task-actions.js";

function buildTaskDetail(detail) {
  const task = detail.task || {};
  const idea = detail.idea || null;
  const draft = detail.draft || null;
  const approvals = Array.isArray(detail.approvals) ? detail.approvals : [];
  const attempts = Array.isArray(detail.attempts) ? detail.attempts : [];
  const imageTasks = Array.isArray(detail.imageTasks) ? detail.imageTasks : [];
  const assets = Array.isArray(detail.assets) && detail.assets.length > 0 ? detail.assets
    : (detail.preview && Array.isArray(detail.preview.assets) ? detail.preview.assets : []);
  const stateValue = task.state || '';
  const terminal = TERMINAL_STATES.has(stateValue);
  const publishMode = (state.status && state.status.control && state.status.control.publishMode)
    || (state.health && state.health.publishMode) || '';
  const latestAttempt = attempts.length > 0 ? attempts[attempts.length - 1] : null;

  const card = h('section', { class: 'card' });
  card.appendChild(h('div', { class: 'detail-head' },
    h('div', { class: 'detail-heading' },
      h('div', { class: 'result-status' }, stateBadge(stateValue), terminal ? badge('终态', 'muted', false) : null),
      h('h2', { class: 'detail-title' }, (idea && idea.topic) || (draft && textSnippet(draft.text, 46)) || '未命名任务'),
      h('div', { class: 'detail-sub' },
        h('span', { class: 'mono' }, task.taskId || '—'),
        h('span', {}, `创建 ${fmtDateTime(task.createdAt)}`),
        h('span', {}, `更新 ${fmtRelative(task.updatedAt)}`),
      ),
    ),
    h('div', { class: 'result-status' },
      approvals.some((approval) => approval.status === 'pending')
        ? h('a', { class: 'btn btn-outline btn-sm', href: '#/approvals' }, icon('inbox', 14), '去核对审批')
        : null,
    ),
  ));

  if (task.errorCode) {
    card.appendChild(h('div', { class: 'detail-section' },
      h('div', { class: 'warning-box danger' }, icon('alert', 15),
        h('div', {}, h('div', {}, `任务错误：${task.errorCode}`), h('div', { class: 'mono' }, task.errorMessage || '（无错误说明）')),
      ),
    ));
  }

  const actions = h('div', { class: 'action-bar', id: 'task-actions' });
  const unbound = !task.accountId && !task.approvalId && ['READY_TO_PUBLISH', 'READY_FOR_APPROVAL'].includes(stateValue);
  if (unbound) card.appendChild(h('p', { class: 'notice' }, '此草稿还未绑定微信账号。连接执行器并登录后，点击「重新审核并绑定」。'));
  const actionDefs = buildTaskActionDefs({ stateValue, terminal, latestAttempt, publishMode, unbound });
  for (const def of actionDefs) {
    const btn = h('button', {
      class: `btn ${def.danger ? 'btn-danger' : def.tone === 'warn' ? 'btn-warn' : def.primary ? 'btn-primary' : 'btn-outline'} btn-sm`,
      type: 'button',
      title: def.enabled ? (def.title || '') : def.disabledReason,
      disabled: !def.enabled,
    }, icon(def.icon, 14), def.label);
    btn.addEventListener('click', def.run);
    // 原生 disabled 按钮在部分浏览器上不显示 title 提示，外包一层确保 tooltip 可见
    actions.appendChild(def.enabled ? btn : h('span', { class: 'btn-tip-wrap', title: def.disabledReason }, btn));
  }
  const note = h('span', { class: 'action-note' }, buildActionNote({ stateValue, publishMode, latestAttempt }));
  actions.appendChild(note);
  card.appendChild(actions);

  card.appendChild(buildTimelineSection(detail.audit || []));
  card.appendChild(buildIdeaSection(idea));
  card.appendChild(buildDraftSection(draft, detail.draftVersions || []));
  card.appendChild(buildAssetsSection(assets));
  card.appendChild(buildTaskApprovalsSection(approvals));
  card.appendChild(buildAttemptsSection(attempts));
  if (imageTasks.length > 0) card.appendChild(buildImageTasksSection(imageTasks));
  card.appendChild(buildTechnicalSection(task, detail.preview));
  return card;
}

const publishingTasks = new Set();

function buildTaskActionDefs({ stateValue, terminal, latestAttempt, publishMode, unbound }) {
  const taskId = state.taskSel;
  const publishBlocked = !['APPROVAL_REQUIRED', 'POLICY_AUTONOMOUS'].includes(publishMode);
  const publishBlockedReason = publishMode === 'PREPARE_ONLY'
    ? '当前为 PREPARE_ONLY，仅准备图文，不点击发表'
    : publishMode
      ? `当前发布模式为 ${publishMode}，发表会被后端拒绝`
      : '发布模式未知，暂不启用发表';
  return [
    {
      label: '重写并审核', icon: 'spark', enabled: ['IDEA_CREATED', 'DRAFTING', 'DRAFT_READY', 'IMAGE_READY', 'READY_FOR_APPROVAL', 'READY_TO_PUBLISH', 'APPROVED'].includes(stateValue),
      disabledReason: '仅创作和审批阶段可以重写；图片处理中或发布流程中的任务请先完成或取消',
      run: () => openComposeTaskModal(taskId),
    },
    {
      label: unbound ? '重新审核并绑定' : '只审核', icon: 'shield',
      enabled: unbound || ['DRAFT_READY', 'IMAGE_READY'].includes(stateValue),
      disabledReason: '仅正文或配图准备完成后可以审核',
      run: () => openReviewTaskModal(taskId),
    },
    {
      label: '申请审批', icon: 'inbox', enabled: !unbound && publishMode === 'APPROVAL_REQUIRED' && ['READY_FOR_APPROVAL', 'READY_TO_PUBLISH'].includes(stateValue),
      disabledReason: '仅待审批（READY_FOR_APPROVAL）任务可申请审批',
      run: () => openRequestApprovalModal(taskId),
    },
    {
      label: '准备（不发表）', icon: 'monitor', enabled: stateValue === 'APPROVED' || (!unbound && publishMode !== 'APPROVAL_REQUIRED' && ['READY_FOR_APPROVAL', 'READY_TO_PUBLISH'].includes(stateValue)),
      disabledReason: '仅已批准（APPROVED）任务可准备朋友圈界面',
      run: () => openPrepareModal(taskId),
    },
    {
      // PREPARE_ONLY 下禁用「发表」，避免让人误以为可以真的发布；
      // openPublishModal 里的后端错误展示路径保持不变（APPROVAL_REQUIRED 等模式下仍会使用）。
      label: publishingTasks.has(taskId) ? '正在发表…' : publishMode === 'POLICY_AUTONOMOUS' ? '直接发表' : '发表', icon: 'send', enabled: !unbound && !publishingTasks.has(taskId) && !publishBlocked && (stateValue === 'PREPARED' || (publishMode === 'POLICY_AUTONOMOUS' && ['READY_FOR_APPROVAL', 'READY_TO_PUBLISH', 'APPROVED', 'QUEUED'].includes(stateValue))),
      tone: 'warn',
      disabledReason: publishBlockedReason,
      run: () => openPublishModal(taskId),
    },
    {
      label: '取消', icon: 'x', enabled: !terminal && stateValue !== 'UNCERTAIN', danger: true,
      disabledReason: terminal ? '终态任务不可取消' : '结果不确定（UNCERTAIN）不可取消',
      run: () => openCancelModal(taskId),
    },
    {
      label: '核验', icon: 'check', enabled: Boolean(latestAttempt),
      disabledReason: '没有发布尝试可核验',
      run: () => openVerifyModal(taskId, latestAttempt),
    },
  ];
}

function buildActionNote({ stateValue, publishMode, latestAttempt }) {
  const parts = [`当前状态：${STATE_ZH[stateValue] || stateValue || '未知'}`];
  if (stateValue === 'READY_FOR_APPROVAL') parts.push(publishMode === 'APPROVAL_REQUIRED' ? '批准后可准备朋友圈。' : '审核通过，可直接准备。');
  else if (stateValue === 'APPROVED') parts.push('已批准：可准备朋友圈（只填图文，不点击发表）。');
  else if (stateValue === 'PREPARED') parts.push('图文已准备，等待所有者授权发表。');
  if (publishMode === 'PREPARE_ONLY') parts.push('当前为 PREPARE_ONLY：发表已禁用，仅准备图文，不点击发表。');
  else if (publishMode === 'POLICY_AUTONOMOUS') parts.push('当前为不审批直接发表：已审核内容无需逐条审批；仍核对账号、内容哈希与限额。');
  if (latestAttempt && latestAttempt.state === 'UNCERTAIN') parts.push('最新尝试结果不确定：禁止重复发表，请先核验。');
  return parts.join(' ');
}

export { buildTaskDetail, publishingTasks };
