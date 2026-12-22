import { h, hashBlock, icon, shortHash, shortId } from "./dom.js";
import { modalRow, modalSection, openModal } from "./modal.js";
import { api } from "./api.js";
import { describeError, toast } from "./feedback.js";
import { refreshCurrent } from "./router.js";
import { taskById, visibilityText } from "./format.js";
import { ATTEMPT_STATE_ZH, STATE_ZH } from "./labels.js";
import { state } from "./state.js";
import { publishingTasks } from "./task-detail.js";

function openComposeTaskModal(taskId) {
  const toneInput = h('input', { class: 'input', type: 'text', maxlength: '80', placeholder: '例如：更短、更口语、少一点判断' });
  const feedbackInput = h('textarea', { class: 'textarea modal-textarea', maxlength: '1000', placeholder: '例如：第二段太满，删掉总结句；不要用括号内心戏' });
  const content = [
    modalSection('重写参数',
      h('div', { class: 'field' }, h('label', { class: 'field-label' }, h('span', {}, '语气'), h('span', { class: 'field-hint' }, '可选')), toneInput),
      h('div', { class: 'field', style: { marginBottom: '0' } }, h('label', { class: 'field-label' }, h('span', {}, '修改反馈'), h('span', { class: 'field-hint' }, '可选')), feedbackInput),
    ),
    h('div', { class: 'modal-warning' }, icon('info', 14), h('span', {}, '会调用模型重写草稿并重新审核；审核通过后按所选发表模式继续。不会准备或发表。')),
  ];
  openModal({
    title: '重写并重新审核？',
    subtitle: `任务 ${shortId(taskId, 18)} 的当前草稿会被新版本替换（旧版本保留在草稿历史中）。`,
    iconName: 'spark',
    content,
    confirmText: '重写并审核',
    confirmIcon: 'spark',
    onConfirm: async () => {
      const options = {};
      if (toneInput.value.trim()) options.tone = toneInput.value.trim();
      if (feedbackInput.value.trim()) options.feedback = feedbackInput.value.trim();
      const result = await api.compose(taskId, options);
      return result;
    },
    after: (result) => {
      const review = result && result.review ? result.review : {};
      if (review.passed) toast('已重写并通过审核', '请按当前发表模式到任务页继续。', 'success');
      else toast('已重写，但审核未通过', (review.notes && review.notes[0]) || '请查看审核说明。', 'warn');
      refreshCurrent(true);
    },
  });
}

function openReviewTaskModal(taskId) {
  openModal({
    title: '只重新审核当前草稿？',
    subtitle: '不会重写正文；审核通过后按所选发表模式继续。',
    iconName: 'shield',
    confirmText: '开始审核',
    confirmIcon: 'shield',
    onConfirm: async () => api.review(taskId),
    after: (result) => {
      const review = result && result.review ? result.review : {};
      if (review.passed) toast('审核通过', '请到任务页按当前发表模式继续。', 'success');
      else toast('审核未通过', (review.notes && review.notes[0]) || '请查看审核说明。', 'warn');
      refreshCurrent(true);
    },
  });
}

function openRequestApprovalModal(taskId) {
  openModal({
    title: '为这个任务创建审批？',
    subtitle: '只会为待审批状态的任务创建一次性审批，不会准备或发表。',
    iconName: 'inbox',
    confirmText: '创建审批',
    confirmIcon: 'inbox',
    onConfirm: async () => api.requestApproval(taskId),
    after: (result) => {
      const approval = result && result.approval ? result.approval : null;
      toast('已创建审批', approval ? `审批 ${shortId(approval.approvalId, 18)} 等待你核对。` : '请到待审批页查看。', 'success');
      refreshCurrent(true);
    },
  });
}

function openPrepareModal(taskId) {
  const detail = taskById(taskId);
  const summary = detail && detail.task ? detail.task : {};
  const content = [
    h('div', { class: 'modal-warning' }, icon('monitor', 14),
      h('span', {}, '准备会打开微信朋友圈编辑界面并填入已批准的图文，但不会点击发表。需要桌面执行器启用且健康；未启用时后端会返回错误码。'),
    ),
    modalSection('任务摘要',
      h('div', { class: 'modal-rows' },
        modalRow('任务', h('span', { class: 'mono' }, shortId(taskId, 22))),
        modalRow('当前状态', STATE_ZH[summary.state] || summary.state || '—'),
        modalRow('内容哈希', h('span', { class: 'mono' }, shortHash(summary.contentHash, 24))),
      ),
    ),
  ];
  openModal({
    title: '准备朋友圈编辑界面？',
    subtitle: '只填图文并截图，绝不点击发表。',
    iconName: 'monitor',
    tone: 'warn',
    content,
    confirmText: '准备（不发表）',
    onConfirm: async () => api.prepare(taskId),
    after: (result) => {
      toast('准备请求已返回', (result && (result.message || result.status)) || '请到任务详情查看准备结果。', 'success');
      refreshCurrent(true);
    },
  });
}

function openPublishModal(taskId) {
  const selectedMode = (state.config && state.config.publishMode) || (state.health && state.health.publishMode);
  if (selectedMode === 'POLICY_AUTONOMOUS') {
    if (publishingTasks.has(taskId)) return;
    publishingTasks.add(taskId);
    // The initiating control is retained when the task view is refreshed.
    for (const item of document.querySelectorAll('.task-actions button')) {
      if (item.textContent.trim() === '直接发表') { item.disabled = true; item.textContent = '正在发表…'; }
    }
    toast('正在发表', '正在执行并核验结果，请勿重复操作。', 'info');
    api.publish(taskId).then((result) => {
      toast('直接发表已返回', result.message || '请核对发表结果', result.uncertain ? 'warn' : 'success');
    }).catch((error) => { toast('直接发表未完成', describeError(error).detail, 'error'); }).finally(() => {
      publishingTasks.delete(taskId);
      refreshCurrent(true);
    });
    return;
  }
  const summary = taskById(taskId);
  const task = (summary && summary.task) || {};
  const approval = (summary && summary.approval) || null;
  const contentHash = (approval && approval.contentHash) || task.contentHash || '';
  const publishMode = (state.status && state.status.control && state.status.control.publishMode)
    || (state.health && state.health.publishMode) || '';
  const content = [
    h('div', { class: 'modal-warning danger' }, icon('alert', 14),
      h('span', {}, '发表会真实写入你的朋友圈，无法从客户端撤回。当前客户端不会自动重试；如果结果不确定，必须先核验，不能重复发表。'),
    ),
    modalSection('发表摘要',
      h('div', { class: 'modal-rows' },
        modalRow('任务', h('span', { class: 'mono' }, shortId(taskId, 22))),
        modalRow('发布模式', `${publishMode || '未知'}${publishMode === 'PREPARE_ONLY' ? '（后端会拒绝发表）' : ''}`),
        modalRow('目标账号', h('span', { class: 'mono' }, task.accountId || '—')),
        modalRow('可见范围', visibilityText(task.visibility)),
        modalRow('审批', h('span', { class: 'mono' }, approval ? shortId(approval.approvalId, 20) : '无有效审批')),
      ),
    ),
    modalSection('内容哈希 · SHA-256（完整）', hashBlock('', contentHash)),
    publishMode === 'PREPARE_ONLY'
      ? h('div', { class: 'modal-warning' }, icon('info', 14), h('span', {}, '预期结果：后端返回 PUBLISH_MODE_DISABLED。客户端会原样展示错误码，不会伪造成功。'))
      : null,
  ];
  openModal({
    title: '确认发表这条朋友圈？',
    subtitle: '这是不可逆操作，需要你再次确认内容哈希。',
    iconName: 'send',
    danger: true,
    content,
    confirmText: '确认发表',
    onConfirm: async () => api.publish(taskId, approval ? approval.approvalId : undefined),
    after: (result) => {
      toast('发表调用已返回', (result && (result.message || (result.attempt && result.attempt.state))) || '请到任务详情核验结果，不要重复发表。', 'success', { duration: 7000 });
      refreshCurrent(true);
    },
  });
}

function openCancelModal(taskId) {
  openModal({
    title: '取消这个任务？',
    subtitle: '取消会作废该任务所有待审批，任务进入 CANCELLED；已发表内容不受影响。',
    iconName: 'x',
    danger: true,
    confirmText: '确认取消',
    onConfirm: async () => api.cancelTask(taskId),
    after: (result) => {
      toast('任务已取消', result && result.state ? `当前状态：${STATE_ZH[result.state] || result.state}` : '', 'success');
      refreshCurrent(true);
    },
  });
}

function openVerifyModal(taskId, attempt) {
  if (!attempt || !attempt.attemptId) {
    toast('没有可核验的发布尝试', '', 'warn');
    return;
  }
  const content = [
    h('div', { class: 'modal-warning' }, icon('check', 14),
      h('span', {}, '核验只读取发表结果并确认成功，不会重试发表。用于结果不确定（UNCERTAIN）的尝试。'),
    ),
    modalSection('尝试摘要',
      h('div', { class: 'modal-rows' },
        modalRow('尝试 ID', h('span', { class: 'mono' }, shortId(attempt.attemptId, 24))),
        modalRow('尝试状态', ATTEMPT_STATE_ZH[attempt.state] || attempt.state || '—'),
        modalRow('发布模式', attempt.mode || '—'),
        modalRow('内容哈希', h('span', { class: 'mono' }, shortHash(attempt.contentHash, 24))),
      ),
    ),
  ];
  openModal({
    title: '核验这次发布尝试？',
    subtitle: '核验成功才会把任务收敛为 PUBLISHED。',
    iconName: 'check',
    content,
    confirmText: '开始核验',
    onConfirm: async () => api.verify(attempt.attemptId),
    after: (result) => {
      const verification = result && result.verification ? result.verification : null;
      if (verification && verification.verified) toast('核验成功', '已确认发表，任务会收敛为 PUBLISHED。', 'success');
      else toast('核验未确认发表', (verification && verification.method) ? `方式：${verification.method}` : '请人工核对朋友圈后再处理。', 'warn');
      refreshCurrent(true);
    },
  });
}

export { openCancelModal, openComposeTaskModal, openPrepareModal, openPublishModal, openRequestApprovalModal, openReviewTaskModal, openVerifyModal };
