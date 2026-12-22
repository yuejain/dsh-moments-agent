import { state } from "./state.js";
import { h, icon } from "./dom.js";
import { openModal } from "./modal.js";
import { api } from "./api.js";
import { toast } from "./feedback.js";
import { refreshCurrent } from "./router.js";
import { modeText } from "./format.js";

function buildDesktopConnectionCard(result) {
  const local = result.status === 'fulfilled' ? result.value : null;
  const config = state.config && state.config.desktopExecutor;
  const remote = (state.health && state.health.desktopExecutor) || {};
  const health = local && local.health;
  const enabled = !!(config && config.enabled);
  const endpoint = local && local.embedded ? `http://127.0.0.1:${local.port}` : (config && config.baseUrl);
  const toggle = h('button', { class: 'btn btn-primary', type: 'button', disabled: !config || !local || !local.embedded || local.restartRequired },
    enabled ? '停用插件连接' : '验证并启用连接');
  toggle.addEventListener('click', () => openModal({
    title: enabled ? '停用桌面执行器连接？' : '连接内置桌面执行器？',
    subtitle: `连接地址：${endpoint}`,
    content: [h('p', {}, '只修改插件到执行器的连接，不更改发表模式、账号和调度设置。启用前验证令牌和服务，保存后立即生效并在重启后保留。'),
      h('p', {}, '如果已经开启自动发送并选择允许发表的模式，连接恢复后可能执行队列中的内容；可先暂停自动运行。')],
    confirmText: enabled ? '停用连接' : '验证并连接',
    onConfirm: () => api.connectExecutor(!enabled, endpoint),
    after: () => { toast('桌面连接已保存', '已持久化；服务就绪不代表已经发表。', 'success'); refreshCurrent(true); },
  }));
  return h('section', { class: 'card', id: 'desktop-connection-settings' },
    h('div', { class: 'card-head' }, h('div', {}, h('h3', { class: 'card-title' }, icon('monitor'), '桌面执行器连接'),
      h('p', { class: 'card-sub' }, '查看服务状态并连接插件'))),
    h('div', { class: 'card-body' },
      h('p', {}, local && local.embedded ? `内置服务：运行中 · PID ${local.pid} · 端口 ${local.port}` : '内置服务未就绪。若仅打开了管理页面，请从「本机与连接」退出客户端，再从 DSH 选择「打开朋友圈」。'),
      h('p', {}, health ? `管理员：${health.adminPrivilege ? '是' : '否'} · OCR：${health.ocrAvailable ? '可用' : '不可用'} · 驱动：${health.driver}` : '权限与 OCR：尚未取得诊断'),
      h('p', {}, `插件连接：${config ? (enabled ? '已启用' : '未启用') : '配置未读取'} · ${remote.message || '等待检测'}`),
      local && local.restartRequired ? h('p', { class: 'field-help' }, '数据目录已更改，请重启客户端。') : null,
      toggle));
}

function buildInputModeCard(result) {
  const local = result.status === 'fulfilled' ? result.value : null;
  const ready = !!(local && local.embedded);
  const label = (mode) => mode === 'quiet' ? '隐身接力（实验性）' : mode === 'background' ? '后台输入（实验性）' : '前台鼠标输入';
  const select = h('select', { class: 'form-control', 'aria-label': '桌面输入方式', disabled: !ready },
    h('option', { value: 'foreground' }, '前台鼠标输入'),
    h('option', { value: 'background' }, '后台输入（实验性）'),
    h('option', { value: 'quiet' }, '隐身接力（实验性）'));
  select.value = ready ? (local.savedInputMode || local.inputMode || 'foreground') : 'foreground';
  const save = h('button', { class: 'btn btn-primary', type: 'button', disabled: !ready }, '保存输入方式');
  save.addEventListener('click', async () => {
    save.disabled = true;
    try {
      const response = await api.setInputMode(select.value);
      toast('输入方式已保存', response.restartRequired ? '重启客户端后生效。' : '设置已生效。', 'success');
      refreshCurrent(true);
    } catch (error) { toast('保存失败', error.message || String(error), 'error'); }
    finally { save.disabled = !ready; }
  });
  return h('section', { class: 'card', id: 'desktop-input-settings' },
    h('div', { class: 'card-head' }, h('h3', { class: 'card-title' }, '桌面输入与后台截图')),
    h('div', { class: 'card-body' },
      h('p', {}, ready ? `当前运行：${label(local.inputMode)} · 截图：${local.backgroundCapture ? '后台窗口合成' : '前台截图'}` : '未取得内置执行器状态，请启动新版 EXE。'),
      ready && local.inputRestartRequired ? h('p', { class: 'field-help' }, `已保存：${label(local.savedInputMode)}。请退出并重新打开 EXE。`) : null,
      select, h('p', { class: 'field-help' }, '后台输入需要微信保持登录、窗口非最小化、桌面未锁定，窗口约为 1200×900。输入正文时会使用剪贴板。'),
      h('p', { class: 'field-help' }, '隐身接力会在任务期间透明化微信窗口，结束后恢复；仍可能短暂闪现。后台发表尚未验证。'), save));
}

function buildPublishModeCard() {
  const current = (state.config && state.config.publishMode) || 'PREPARE_ONLY';
  let selected = current;
  const descriptions = [
    ['PREPARE_ONLY', '仅准备不发表', '审核通过即可准备微信编辑器和截图；所有发表请求被阻止。'],
    ['APPROVAL_REQUIRED', '审批后发表', '每条内容需要有效的一次性人工审批，发表前核销审批并复核内容。'],
    ['POLICY_AUTONOMOUS', '不审批直接发表', '内容审核通过后可直接发表，不创建逐条人工审批。已开启的定时发送也按此模式执行。'],
  ];
  const options = h('div', { class: 'publish-mode-options', role: 'radiogroup', 'aria-label': '发表模式三级选项' });
  for (const [value, title, description] of descriptions) {
    const input = h('input', { type: 'radio', name: 'publish-mode', value, checked: current === value, 'aria-label': title });
    input.addEventListener('change', () => { selected = value; });
    options.appendChild(h('label', { class: 'publish-mode-option' }, input,
      h('span', {}, h('strong', {}, title), h('small', {}, description))));
  }
  const save = h('button', { class: 'btn btn-primary', type: 'button' }, '应用并同步模式');
  save.addEventListener('click', () => openModal({
    title: `切换为「${modeText(selected)}」？`,
    subtitle: selected === 'POLICY_AUTONOMOUS' ? '此模式下后续已审核内容无需逐条人工审批。' : '选择后会同步更新插件与本进程执行器。',
    content: [h('p', {}, '账号核对、内容审核、去重、限额、暂停、Kill Switch 和不确定结果保护仍然生效。已准备或正在发表的任务须先完成或取消。')],
    danger: selected === 'POLICY_AUTONOMOUS', confirmText: '确认应用',
    onConfirm: () => api.setPublishMode(selected, current),
    after: () => { toast('发表模式已同步', modeText(selected), 'success'); refreshCurrent(true); },
  }));
  return h('section', { class: 'card', id: 'publish-mode-settings' },
    h('div', { class: 'card-head' }, h('div', {}, h('h3', { class: 'card-title' }, icon('send'), '发表模式'),
      h('p', { class: 'card-sub' }, state.config ? `当前：${modeText(current)} · 保存后持久化，重启继续生效` : '请先连接插件'))),
    h('div', { class: 'card-body' }, options,
      h('p', { class: 'field-help' }, '定时发送需单独开启。'), save));
}

export { buildDesktopConnectionCard, buildInputModeCard, buildPublishModeCard };
