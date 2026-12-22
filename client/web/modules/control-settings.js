import { state } from "./state.js";
import { badge, h, icon } from "./dom.js";
import { fmtMinutes, modeText } from "./format.js";
import { modalSection, openModal } from "./modal.js";
import { api } from "./api.js";
import { toast } from "./feedback.js";
import { refreshCurrent } from "./router.js";

function buildControlPanelCard() {
  const control = (state.status && state.status.control) || {};
  const config = state.config || {};
  const policy = config.policy || {};
  const rows = [];

  function controlRow({ iconName, name, desc, badgeTone, badgeLabel, actionLabel, actionTone, onAction, disabled }) {
    const btn = h('button', {
      class: `btn ${actionTone === 'danger' ? 'btn-danger' : actionTone === 'primary' ? 'btn-primary' : 'btn-outline'} btn-sm`,
      type: 'button',
      disabled: Boolean(disabled),
    }, icon(actionTone === 'danger' ? 'power' : actionTone === 'primary' ? 'play' : 'pause', 14), actionLabel);
    btn.addEventListener('click', onAction);
    rows.push(h('div', { class: 'control-row' },
      h('div', { class: 'control-icon' }, icon(iconName, 16)),
      h('div', { class: 'control-text' }, h('div', { class: 'control-name' }, name), h('div', { class: 'control-desc' }, desc)),
      h('div', { class: 'control-action' }, badge(badgeLabel, badgeTone, true)),
      btn,
    ));
  }

  controlRow({
    iconName: 'pause',
    name: '暂停系统',
    desc: '暂停后不会创建新任务，也不会执行新的 GUI 发表；已开始但未发表的任务会安全停止。',
    badgeTone: control.paused ? 'warn' : 'ok',
    badgeLabel: control.paused ? '已暂停' : '未暂停',
    actionLabel: control.paused ? '恢复' : '暂停',
    actionTone: control.paused ? 'primary' : 'outline',
    onAction: () => openPauseModal(!control.paused),
  });

  controlRow({
    iconName: 'power',
    name: 'Kill Switch',
    desc: '阻止所有新的创作、准备与发表操作，并持久化到数据库。只有停机维护时才应启用。',
    badgeTone: control.killSwitch ? 'danger' : 'ok',
    badgeLabel: control.killSwitch ? '已启用' : '关闭',
    actionLabel: control.killSwitch ? '解除' : '启用',
    actionTone: control.killSwitch ? 'outline' : 'danger',
    onAction: () => openKillModal(!control.killSwitch),
  });

  const policyTiles = h('div', { class: 'policy-grid', style: { marginTop: '14px' } },
    policyTile('发布模式', modeText(control.publishMode || config.publishMode || '')),
    policyTile('自主调度', control.scheduleEnabled ? '已启用' : '未启用'),
    policyTile('每日上限', policy.dailyLimit !== undefined ? `${policy.dailyLimit} 条` : '—'),
    policyTile('最小间隔', policy.minIntervalMinutes !== undefined ? fmtMinutes(policy.minIntervalMinutes) : '—'),
    policyTile('静默时段', Array.isArray(policy.quietHours) ? policy.quietHours.join(' – ') : '—'),
    policyTile('审批有效期', policy.approvalTtlMinutes !== undefined ? fmtMinutes(policy.approvalTtlMinutes) : '—'),
    policyTile('最低发布分', policy.minScoreToPublish !== undefined ? String(policy.minScoreToPublish) : '—'),
    policyTile('时区', policy.timeZone || '—'),
  );

  return h('section', { class: 'card' },
    h('div', { class: 'card-head' },
      h('div', {}, h('h3', { class: 'card-title' }, icon('shield'), '所有者控制'), h('p', { class: 'card-sub' }, '暂停、恢复与紧急停止')),
    ),
    h('div', { class: 'card-body' }, rows, policyTiles,
      h('div', { class: 'notice warn', style: { marginTop: '14px' } }, icon('alert', 15),
        h('span', {}, '暂停与 Kill Switch 会阻止新的自动操作。第三档无需逐条人工审批；已开启的发送调度可直接发送已审核内容。客户端不会自行恢复被暂停的系统。'),
      ),
    ),
  );
}

function policyTile(key, value) {
  return h('div', { class: 'policy-tile' }, h('div', { class: 'policy-key' }, key), h('div', { class: 'policy-val' }, value || '—'));
}

function openPauseModal(shouldPause) {
  const reasonInput = h('textarea', { class: 'textarea modal-textarea', maxlength: '300', placeholder: '例如：需要停机维护（可选，写入审计）' });
  const content = [
    h('div', { class: `modal-warning${shouldPause ? '' : ''}` }, icon('alert', 14),
      h('span', {}, shouldPause
        ? '暂停后不会创建新任务，也不会执行新的 GUI 发表；已开始但未发表的任务会安全停止。恢复前系统保持暂停。'
        : '恢复后自主调度与手动操作会重新可用；不会自动补发暂停期间的内容。'),
    ),
    modalSection('操作原因（可选，写入审计）', reasonInput),
  ];
  openModal({
    title: shouldPause ? '暂停系统？' : '恢复系统？',
    subtitle: shouldPause ? '所有新的创作与发表会被阻止，直到你手动恢复。' : '恢复不会触发任何自动发表。',
    iconName: shouldPause ? 'pause' : 'play',
    tone: shouldPause ? 'warn' : 'primary',
    content,
    confirmText: shouldPause ? '确认暂停' : '确认恢复',
    onConfirm: async () => (shouldPause ? api.pause(reasonInput.value.trim()) : api.resume(reasonInput.value.trim())),
    after: () => {
      toast(shouldPause ? '系统已暂停' : '系统已恢复', '', 'success');
      refreshCurrent(true);
    },
  });
}

function openKillModal(shouldKill) {
  const reasonInput = h('textarea', { class: 'textarea modal-textarea', maxlength: '300', placeholder: '例如：停机维护（可选，写入审计）' });
  const content = [
    h('div', { class: 'modal-warning danger' }, icon('alert', 14),
      h('span', {}, shouldKill
        ? 'Kill Switch 会阻止所有新的创作、准备与发表操作，并持久化到数据库。只有确认需要停机维护时才启用。'
        : '解除后系统会回到正常控制状态；请确认维护已经结束。'),
    ),
    modalSection('操作原因（可选，写入审计）', reasonInput),
  ];
  openModal({
    title: shouldKill ? '启用 Kill Switch？' : '解除 Kill Switch？',
    subtitle: shouldKill ? '这是一个会持久化的全局熔断开关。' : '解除前请确认没有正在进行的人工发表。',
    iconName: 'power',
    danger: shouldKill,
    content,
    confirmText: shouldKill ? '确认启用' : '确认解除',
    onConfirm: async () => (shouldKill ? api.kill(reasonInput.value.trim()) : api.unkill(reasonInput.value.trim())),
    after: () => {
      toast(shouldKill ? 'Kill Switch 已启用' : 'Kill Switch 已解除', '', 'success');
      refreshCurrent(true);
    },
  });
}

export { buildControlPanelCard, policyTile };
