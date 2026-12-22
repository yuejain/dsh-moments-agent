import { h, icon } from "./dom.js";
import { buildErrorCard, describeError, toast } from "./feedback.js";
import { refreshCurrent, saveAndReadBack, settingsEqual } from "./router.js";
import { state } from "./state.js";
import { fmtDateTime, modeText } from "./format.js";
import { api } from "./api.js";
import { openModal } from "./modal.js";

function buildAutonomyScheduleCard(result) {
  const card = h('section', { class: 'card autonomy-schedule-card', id: 'autonomy-schedule' },
    h('div', { class: 'card-head' }, h('div', {},
      h('h3', { class: 'card-title' }, icon('clock'), '自主调度'),
      h('p', { class: 'card-sub' }, '自主创作与自动发送分别控制 · 自动读取当前设置，保存后生效并持久保留'))));
  if (result.status !== 'fulfilled') {
    card.appendChild(h('div', { class: 'card-body' },
      h('p', { class: 'field-help' }, '未读取到调度设置，已禁止保存。请更新并重载 0.2.7 或更新的 DSH 插件。'),
      buildErrorCard(result.reason, { onRetry: () => refreshCurrent(true), retryLabel: '重新读取调度' })));
    return card;
  }
  const saved = result.value;
  if (!state.automationDirty || !state.automationDraft) {
    state.automationDraft = JSON.parse(JSON.stringify({ scheduleEnabled: saved.scheduleEnabled,
      scheduler: saved.scheduler, policy: saved.policy }));
  }
  const draft = state.automationDraft;
  const humanize = draft.policy.humanize;
  const notice = h('p', { class: 'field-help', role: 'status' }, state.automationDirty ? '有未保存的修改。' : '已载入服务器保存的设置。');
  const dirty = () => { state.automationDirty = true; notice.textContent = '有未保存的修改；后台刷新不会覆盖正在编辑的内容。'; };
  const field = (title, input) => h('label', { class: 'field' }, h('span', { class: 'field-label' }, title), input);
  const input = (title, target, key, options = {}) => {
    const node = h('input', { class: 'input', 'aria-label': title, type: 'number', required: true,
      step: options.type === 'time' ? 60 : 1, value: target[key], ...options });
    node.addEventListener('input', () => { target[key] = node.type === 'number' ? Number(node.value) : node.value; dirty(); });
    return field(title, node);
  };
  const toggle = (title, target, key) => {
    const node = h('input', { type: 'checkbox', checked: target[key], 'aria-label': title });
    node.addEventListener('change', () => { target[key] = node.checked; dirty(); });
    return h('label', { class: 'schedule-toggle' }, node, h('strong', {}, title));
  };
  const grid = (...items) => h('div', { class: 'schedule-fields' }, ...items);
  const form = h('form', { class: 'card-body' });
  form.append(
    h('section', { class: 'schedule-section' }, h('h4', {}, '自主创作'),
      toggle('启用自主创作', draft, 'scheduleEnabled'),
      h('p', { class: 'field-help' }, '定期判断有没有值得表达的内容；可选择沉默。存在未结束任务时等待处理，不会不断堆积草稿。'),
      grid(input('检查间隔（秒）', draft.scheduler, 'tickSeconds', { min: 15, max: 3600 }),
        input('每次创作概率（%）', { get value() { return Number((draft.scheduler.ideaProbability * 100).toFixed(2)); },
          set value(value) { draft.scheduler.ideaProbability = value / 100; } }, 'value', { min: 0, max: 100, step: 0.01 }),
        input('创作随机延迟（秒）', draft.scheduler, 'jitterSeconds', { min: 0, max: 3600 }))),
    h('section', { class: 'schedule-section' }, h('h4', {}, '自动发送'),
      toggle('启用自动发送', humanize, 'enabled'),
      h('p', { class: 'field-help' }, '仅准备模式始终不发表；审批模式只发送有效批准的内容；第三档可发送审核通过的内容，无逐条人工审批。'),
      grid(input('每日发表上限（条）', draft.policy, 'dailyLimit', { min: 0, max: 20 }),
        input('最小发表间隔（分钟）', draft.policy, 'minIntervalMinutes', { min: 0, max: 10080 }),
        input('发送随机延迟下限（秒）', humanize.delaySeconds, 0, { min: 0, max: 3600 }),
        input('发送随机延迟上限（秒）', humanize.delaySeconds, 1, { min: 0, max: 3600 }),
        input('活跃时段开始', humanize.activeHours, 0, { type: 'time' }),
        input('活跃时段结束', humanize.activeHours, 1, { type: 'time' }),
        input('静默时段开始', draft.policy.quietHours, 0, { type: 'time' }),
        input('静默时段结束', draft.policy.quietHours, 1, { type: 'time' }),
        input('调度时区', draft.policy, 'timeZone', { type: 'text', placeholder: 'Asia/Singapore' })),
      h('details', {}, h('summary', {}, '更多发送设置'), grid(
        input('额外发送间隔（秒）', humanize, 'minIntervalSeconds', { min: 0, max: 604800 }),
        input('发送时刻抖动（秒）', humanize, 'jitterSeconds', { min: 0, max: 3600 }),
        input('最大自动尝试次数', humanize, 'maxPublishAttempts', { min: 1, max: 5 }),
        input('失败退避下限（秒）', humanize.backoffSeconds, 0, { min: 0, max: 86400 }),
        input('失败退避上限（秒）', humanize.backoffSeconds, 1, { min: 0, max: 86400 }))),
      h('p', { class: 'field-help' }, '时段可跨午夜，静默优先。所有发表共用限额与静默时段；实际间隔取两项间隔中的较大值。已排队任务保留原随机等待时间与重试预算，执行前复检时段和限额；不确定结果不自动重发。')));
  const mode = state.config?.publishMode;
  const status = saved.status || {};
  form.append(h('div', { class: 'schedule-status', 'aria-label': '调度运行状态' },
    h('strong', {}, mode === 'PREPARE_ONLY' ? '当前仅准备，不会自动发表' : `当前：${modeText(mode)}`),
    h('p', {}, `创作${saved.scheduleEnabled ? '已开启' : '已关闭'} · 自动发送${saved.policy.humanize.enabled ? '已开启' : '已关闭'} · 队列 ${(status.queue || []).length} 条`),
    h('p', {}, `下次可发送：${status.nextEligibleAt ? fmtDateTime(status.nextEligibleAt) : '等待条件满足'}`),
    status.lastError ? h('p', {}, `最近错误：${status.lastError.message || status.lastError.code}`) : null));
  const save = h('button', { type: 'submit', class: 'btn btn-primary' }, '保存自主调度');
  const reset = h('button', { type: 'button', class: 'btn btn-outline', onclick: () => {
    state.automationDirty = false; state.automationDraft = null; refreshCurrent(true);
  } }, '重载已保存设置');
  const saveVerified = async (payload) => {
    const {saved} = await saveAndReadBack(() => api.saveAutomation(payload), () => api.automation(),
      value => settingsEqual({ scheduleEnabled:value.scheduleEnabled, scheduler:value.scheduler, policy:value.policy }, payload));
    return saved;
  };
  const afterSave = () => {
    state.automationDirty = false; state.automationDraft = null;
    toast('自主调度已保存', '配置已生效，重启后保留。发表仍受当前模式、暂停和 Kill Switch 约束。', 'success');
    refreshCurrent(true);
  };
  form.addEventListener('submit', async (event) => {
    event.preventDefault();
    if (!form.reportValidity()) return;
    const payload = JSON.parse(JSON.stringify(draft));
    if (payload.policy.humanize.enabled || (payload.scheduleEnabled && !saved.scheduleEnabled)) {
      openModal({ title: '保存并启用自主调度？',
        subtitle: payload.policy.humanize.enabled ? '已审核或已批准的队列内容可能按新设置自动发送。' : '后台可能调用模型自主创作内容。',
        content: [h('p', {}, `当前发表模式：${modeText(mode)}。本操作不修改发表模式，也不解除暂停或 Kill Switch。`)],
        confirmText: '确认保存', onConfirm: () => saveVerified(payload), after: afterSave });
      return;
    }
    save.disabled = true;
    try { await saveVerified(payload); afterSave(); }
    catch (error) { notice.textContent = `保存失败：${describeError(error).detail || String(error)}；修改尚未保存。`; toast('调度保存失败', notice.textContent, 'error'); }
    finally { save.disabled = false; }
  });
  form.append(notice, h('div', { class: 'schedule-actions' }, save, reset));
  card.appendChild(form);
  return card;
}

export { buildAutonomyScheduleCard };
