import { h, icon, setChildren } from './dom.js';
import { request } from './api.js';
import { saveAndReadBack } from './router.js';
import { openModal } from './modal.js';

const endpoint = '/proxy/api/thinking-api';
const manual = '';
const option = (value, text) => h('option', { value }, text);
const button = (label, style = 'btn-outline') => h('button', { type: 'button', class: 'btn btn-sm ' + style }, label);
const select = (id, ...children) => h('select', { class: 'select', id }, children);
const field = (label, input, action = null) => h('div', { class: 'model-field' },
  h('label', { class: 'field-label', for: input.id }, label),
  h('div', { class: 'model-input' },
    input.tagName === 'SELECT' ? h('div', { class: 'select-wrap' }, input) : input, action));
const sourceLabels = { saved: '已加密保存', environment: '使用环境变量', legacy: '使用本机密钥' };
const contextLabels = { task: '关闭 · 仅创作任务', persona: '仅人格', materials: '人格与授权素材' };

function localAddress(address) {
  try { return ['localhost', '127.0.0.1', '[::1]'].includes(new URL(address).hostname); }
  catch { return false; }
}

function serviceOptions(services) {
  const groups = [
    ['内置', ['dsh', 'local']],
    ['国内服务', ['deepseek', 'qwen', 'moonshot', 'zhipu', 'doubao', 'minimax', 'hunyuan', 'qianfan', 'siliconflow']],
    ['国际服务', ['openai', 'anthropic', 'gemini', 'xai', 'openrouter', 'mistral', 'groq']],
    ['本地与自定义', ['ollama', 'lmstudio', 'custom']],
  ];
  return groups.map(([label, ids]) => h('optgroup', { label },
    ids.filter(id => services.has(id)).map(id => option(id, services.get(id).name))));
}

export function buildThinkingCard(result) {
  const current = h('span', { class: 'badge badge-ok model-active' });
  const body = h('div', { class: 'card-body' });
  const card = h('section', { class: 'card model-card', id: 'text-model-settings' },
    h('div', { class: 'card-head' }, h('h3', { class: 'card-title' }, icon('settings'), '文本生成模型'), current), body);
  if (result.status !== 'fulfilled' || result.value.version !== 2) {
    current.hidden = true;
    body.textContent = result.status === 'fulfilled' ? '请在 DSH 重载朋友圈插件，启用新版模型与 API Key 设置。'
      : '暂时无法读取模型配置，请检查 DSH 的插件连接后刷新。';
    return card;
  }
  let data = result.value;
  const services = new Map([['dsh', { id: 'dsh', name: 'DSH 默认模型', configured: true }]]);
  const provider = select('text-provider');
  const protocol = select('text-protocol', option('chat', 'OpenAI · Chat Completions'),
    option('responses', 'OpenAI · Responses'), option('messages', 'Anthropic · Messages'));
  const base = h('input', { class: 'input', id: 'text-url', type: 'url', autocomplete: 'off', spellcheck: 'false',
    placeholder: 'https://example.com/v1', maxlength: 1024 });
  const model = select('text-model');
  const context = select('text-context', ...Object.entries(contextLabels).map(([id, label]) => option(id, label)));
  const contextField = field('人格注入', context);
  const modelId = h('input', { class: 'input', id: 'text-model-id', autocomplete: 'off', spellcheck: 'false', maxlength: 256 });
  const key = h('input', { type: 'password', id: 'text-key', class: 'input', autocomplete: 'new-password',
    autocapitalize: 'off', spellcheck: 'false', maxlength: 4096 });
  const pull = button('拉取模型');
  const reveal = button('显示', 'btn-ghost');
  const remove = button('移除已存密钥', 'btn-ghost');
  const configure = button('配置 API Key');
  const test = button('测试连接');
  const save = button('保存并使用', 'btn-primary');
  const protocolField = field('接口协议', protocol);
  const baseField = field('API 地址（Base URL）', base);
  const modelField = field('模型', model, pull);
  const idField = field('模型 ID', modelId);
  const keyField = field('API Key', key, reveal);
  const keyInfo = h('span');
  const note = h('p', { class: 'model-note' });
  const status = h('div', { class: 'model-status', role: 'status', 'aria-live': 'polite' });
  const info = h('div', { class: 'model-key-info' }, keyInfo, remove);
  const fields = h('div', { class: 'model-fields' }, field('服务商', provider), protocolField, baseField,
    modelField, idField, keyField, info, contextField);
  body.append(fields, note, h('div', { class: 'model-actions' }, status,
    h('div', { class: 'model-buttons' }, configure, test, save)));
  let busy = false;
  const selected = () => services.get(provider.value);
  const external = () => !['dsh', 'local'].includes(provider.value);
  const custom = () => provider.value === 'custom';
  const chosenModel = () => model.value || modelId.value.trim();
  function message(text = '', tone = '') {
    status.textContent = text;
    status.dataset.tone = tone;
  }
  function hideKey() {
    key.type = 'password';
    reveal.textContent = '显示';
    reveal.setAttribute('aria-pressed', 'false');
  }
  function update() {
    const s = selected();
    const ext = external();
    const address = custom() ? base.value.trim().replace(/\/+$/, '') : s.baseUrl;
    const unchanged = !custom() || (address === s.baseUrl && protocol.value === s.protocol);
    const source = unchanged ? sourceLabels[s.keySource] : null;
    const optional = ext && localAddress(address);
    const keyed = optional || !!source || !!key.value.trim();
    const canRequest = ext && !!address && keyed;
    const ready = ext ? canRequest && !!chosenModel() : s.configured;
    const edited = s.id !== data.active || (ext && (!unchanged || chosenModel() !== s.model || !!key.value ||
      context.value !== (s.contextMode ?? 'task')));
    card.dataset.dirty = String(edited || busy);
    fields.classList.toggle('model-built-in', !ext);
    modelField.hidden = keyField.hidden = info.hidden = !ext;
    contextField.hidden = !ext || !s.contextMode;
    protocolField.hidden = baseField.hidden = !custom();
    idField.hidden = !ext || model.value !== manual;
    configure.hidden = ext;
    test.hidden = s.id === 'dsh';
    key.placeholder = source ? '留空沿用，输入新密钥可替换' : optional ? '本机服务无须认证时可留空' : '粘贴此服务的 API Key';
    keyInfo.textContent = source ? source + (s.keySource === 'environment' ? ' · ' + s.keyEnv : '') :
      (unchanged || !s.baseUrl ? '密钥仅对当前 Windows 用户加密保存。' : '地址或协议已变更，不会沿用原密钥。');
    remove.hidden = s.keySource !== 'saved' || !unchanged;
    remove.disabled = busy || data.active === s.id;
    remove.title = data.active === s.id ? '切换到其他服务后可移除' : '';
    note.textContent = s.id === 'dsh' ? '使用 DSH 配置的模型完成选题、正文和审核。'
      : s.id === 'local' ? (s.configured ? s.model + ' · 选题、正文和审核均在本机完成。' : '请先运行 scripts/install-local-text.ps1 安装本机模型。')
        : (!s.contextMode ? '重载 DSH 插件后可配置人格注入。' : context.value === 'task' ? '选题和正文只发送创作任务。'
          : '选题和正文会向此接口发送已保存的 SOUL 表达设定' +
            (context.value === 'materials' ? '。选题时另发最近 6 条授权素材的名称和内容，写稿只保留入选依据。' : '。')) +
          '审核由 DSH 完成。测试连接只请求回复 OK。';
    for (const control of [provider, protocol, base, model, modelId, context, key, reveal, configure]) control.disabled = busy;
    pull.disabled = busy || !canRequest;
    test.disabled = busy || !ready;
    save.disabled = busy || !ready || !edited;
    save.textContent = edited ? '保存并使用' : '使用中';
  }
  function models(list, value) {
    const ids = [...new Set(list)];
    setChildren(model, ids.map(id => option(id, id)), option(manual, '手动输入模型 ID'));
    model.value = ids.includes(value) ? value : manual;
    modelId.value = model.value === manual ? value : '';
  }
  function changeProvider() {
    const s = selected();
    key.value = '';
    hideKey();
    base.value = s.baseUrl || '';
    protocol.value = s.protocol || 'chat';
    context.value = s.contextMode ?? 'task';
    modelId.placeholder = s.id === 'doubao' ? '输入模型 ID 或 ep- 开头的接入点 ID' : '输入服务商提供的完整模型 ID';
    models([...(s.models || []), ...(s.model ? [s.model] : [])], s.model || '');
    message();
    update();
  }
  function load(view, choice = view.active) {
    data = view;
    for (const s of data.services) services.set(s.id, s);
    const active = services.get(data.active);
    current.textContent = '使用中 · ' + active.name + (active.model ? ' / ' + active.model : '') +
      (active.contextMode ? ' · ' + contextLabels[active.contextMode] : '');
    setChildren(provider, serviceOptions(services));
    provider.value = choice;
    changeProvider();
  }
  function payload() {
    return { provider: provider.value, ...(external() ? { model: chosenModel(), apiKey: key.value.trim() } : {}),
      ...(external() && selected().contextMode ? { contextMode: context.value } : {}),
      ...(custom() ? { baseUrl: base.value.trim(), protocol: protocol.value } : {}) };
  }
  async function perform(action) {
    if (busy) return;
    busy = true;
    hideKey();
    update();
    message({ test: '正在测试连接…', models: '正在获取模型…', save: '正在保存…' }[action]);
    try {
      const opts = { method: 'POST', body: payload(), timeout: 95000 };
      if (action === 'models') {
        const { models: ids } = await request(endpoint + '/models', opts);
        const picked = chosenModel();
        models(ids, picked || ids[0]);
        message('已获取 ' + ids.length + ' 个模型。' + (picked && !ids.includes(picked) ? '当前模型未列出，已保留为手动输入。' : ''), 'ok');
      } else if (action === 'test') {
        const r = await request(endpoint + '/test', opts);
        message('连接成功 · ' + r.model + ' 已响应', 'ok');
      } else {
        const { saved } = await saveAndReadBack(() => request(endpoint, opts), () => request(endpoint),
          view => view.active === provider.value && (!external() || view.services.some(s =>
            s.id === provider.value && s.configured && s.model === chosenModel() &&
            (!selected().contextMode || s.contextMode === context.value) && (!key.value || s.keySource === 'saved'))));
        load(saved);
        message('已保存，下一次创作使用此模型。', 'ok');
      }
    } catch (err) { message(err.message || '请求失败，请检查模型设置。', 'error'); }
    finally { busy = false; update(); }
  }
  remove.onclick = () => {
    const id = provider.value;
    openModal({ title: '移除 ' + selected().name + ' 的密钥？', danger: true, confirmText: '移除',
      content: [h('p', {}, '仅移除此面板保存的密钥。若设置过环境变量或旧版密钥，仍可继续使用。')],
      onConfirm: () => request(endpoint + '/forget', { method: 'POST', body: { provider: id } }),
      after: view => { load(view, id); message('已移除面板保存的密钥。', 'ok'); } });
  };
  provider.onchange = changeProvider;
  configure.onclick = () => { provider.value = 'deepseek'; changeProvider(); key.focus(); };
  reveal.onclick = () => {
    if (key.type === 'text') hideKey();
    else { key.type = 'text'; reveal.textContent = '隐藏'; reveal.setAttribute('aria-pressed', 'true'); }
  };
  for (const control of [protocol, base, model, modelId, context, key]) control.addEventListener('input', () => {
    if (control === protocol || control === base) {
      key.value = '';
      context.value = 'task';
      hideKey();
      models([], chosenModel());
    }
    message();
    update();
  });
  for (const control of [protocol, model, context]) control.addEventListener('change', update);
  pull.onclick = () => perform('models');
  test.onclick = () => perform('test');
  save.onclick = () => perform('save');
  load(data);
  return card;
}
