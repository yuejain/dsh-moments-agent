import { $, h, pageSkeleton } from "./dom.js";
import { api, request } from "./api.js";
import { refreshCurrent } from "./router.js";
import { buildErrorCard, describeError, isConnError } from "./feedback.js";
import { loadClientInfo } from "./snapshot.js";
import { session, state } from "./state.js";
import { normalizeSetupData } from "./setup-progress.js";
import { setBanner, setConnection, updateChromeData } from "./chrome.js";
import { buildPersonaCard } from "./persona-settings.js";
import { buildWritingSkillsCard } from "./writing-settings.js";
import { buildChatMemoryCard } from "./chat-memory.js";
import { buildLocalActionsCard, buildMemoryCard } from "./local-settings.js";
import { buildDesktopConnectionCard, buildInputModeCard, buildPublishModeCard } from "./executor-settings.js";
import { buildControlPanelCard } from "./control-settings.js";
import { buildAutonomyScheduleCard } from "./schedule-settings.js";
import { buildClientConfigCard, buildConnectionInfoCard, buildSetupEntryCard } from "./connection-settings.js";
import { buildDiscoveryCard } from "./discovery-settings.js";

function buildThinkingCard(result) {
  const body = h('div', { class: 'card-body' });
  const card = h('section', { class: 'card' }, h('div', { class: 'card-head' },
    h('h3', { class: 'card-title' }, '朋友圈思考 API')), body);
  if (result.status !== 'fulfilled') {
    body.textContent = '当前插件未提供独立思考接口。';
    return card;
  }
  const data = result.value;
  const names = { dsh: 'DSH 默认模型', deepseek: 'DeepSeek', gemini: 'Gemini', local: '本机离线模型' };
  const status = h('p', { role: 'status' }, '当前使用 ' + names[data.active]);
  body.append(status, h('p', {}, '独立 API 只处理选题和正文，文字审核仍用 DSH。选择本机模型后，三步均离线运行。'));
  for (const service of [{ id: 'dsh', configured: true }, ...data.services]) {
    const label = [names[service.id], service.model].filter(Boolean).join(' · ');
    const active = service.id === data.active;
    const activate = h('button', { type: 'button', class: 'btn btn-sm', disabled: active || !service.configured }, active ? '使用中' : '使用');
    const test = h('button', { type: 'button', class: 'btn btn-sm', disabled: !service.configured }, '测试连接');
    async function perform(button, testing) {
      button.disabled = true;
      try {
        const response = await request('/proxy/api/thinking-api' + (testing ? '/test' : ''),
          { method: 'POST', body: { provider: service.id }, timeout: 100000 });
        if (testing) status.textContent = response.model + ' 已返回响应。';
        else await refreshCurrent(true);
      } catch (error) { status.textContent = describeError(error).detail || error.message; }
      finally { button.disabled = false; }
    }
    activate.onclick = () => perform(activate, false);
    test.onclick = () => perform(test, true);
    body.appendChild(h('div', { class: 'local-action' }, h('div', { class: 'control-text' },
      h('div', { class: 'control-name' }, label), service.configured ? null :
        h('div', { class: 'control-desc' }, service.id === 'local' ? '运行 scripts/install-local-text.ps1 安装' : '需配置 ' + service.keyEnv)), service.id === 'dsh' ? null : test, activate));
  }
  return card;
}

async function renderSettings(token) {
  const page = $('#page');
  if (page.childElementCount === 0) page.appendChild(pageSkeleton());
  const results = await Promise.allSettled([
    loadClientInfo(),
    api.clientConfig(),
    api.persona(),
    api.config(),
    api.health(),
    api.status(),
    api.setupState(),
    api.automation(),
    api.writingSkills(),
    api.discovery(),
    api.chatMemory(),
    api.executorInfo(),
    request('/proxy/api/thinking-api'),
  ]);
  if (token !== session.renderSeq) return;
  const [clientInfoResult, clientConfigResult, personaResult, configResult, healthResult, statusResult, setupResult, automationResult, writingSkillsResult, discoveryResult, chatMemoryResult, executorResult, thinkingResult] = results;
  if (clientInfoResult.status === 'fulfilled') {
    // loadClientInfo 已写入 state.client
  }
  if (setupResult.status === 'fulfilled') {
    state.setup.data = normalizeSetupData(setupResult.value);
    state.setup.available = true;
    state.setup.error = null;
  } else {
    state.setup.available = false;
    state.setup.error = setupResult.reason;
    if (!state.setup.data) state.setup.data = normalizeSetupData(null);
  }
  if (clientConfigResult.status === 'fulfilled' && clientConfigResult.value) {
    state.clientConfig = clientConfigResult.value;
    const cfg = clientConfigResult.value;
    if (!state.clientSettingsDirty) state.settingsForm = { baseUrl: cfg.baseUrl || '', tokenFile: cfg.tokenFile || '', dataDir: cfg.dataDir || '' };
  }
  if (personaResult.status === 'fulfilled' && personaResult.value) state.persona = personaResult.value;
  if (configResult.status === 'fulfilled' && configResult.value) state.config = configResult.value;
  if (healthResult.status === 'fulfilled' && healthResult.value) state.health = healthResult.value;
  if (statusResult.status === 'fulfilled' && statusResult.value) state.status = statusResult.value;
  updateChromeData();

  // setup-state 失败不参与“连接异常”判断，避免可选能力失败被误报为断线
  const errors = results.slice(0, 6).filter((item) => item.status === 'rejected').map((item) => item.reason);
  const connError = errors.find(isConnError);
  if (connError) { setConnection('error', describeError(connError).title); setBanner(connError); }
  else if (errors.length > 0) { setConnection('warn', '部分数据异常'); setBanner(null); }
  else { setConnection('ok', '已连接'); setBanner(null); }

  const root = h('div', { class: 'page' });
  if (connError) {
    root.appendChild(buildErrorCard(connError, { onRetry: () => refreshCurrent(true), retryLabel: '重新连接' }));
  }
  const groups = [
    ['creation', '创作与模型', [buildThinkingCard(thinkingResult), buildPersonaCard(personaResult), buildWritingSkillsCard(writingSkillsResult)]],
    ['memory', '社交记忆', [buildChatMemoryCard(chatMemoryResult), buildMemoryCard()]],
    ['publishing', '发表与调度', [buildPublishModeCard(), buildControlPanelCard(), buildAutonomyScheduleCard(automationResult)]],
    ['desktop', '桌面执行器', [buildDesktopConnectionCard(executorResult), buildInputModeCard(executorResult)]],
    ['local', '本机与连接', [buildConnectionInfoCard(clientInfoResult), buildClientConfigCard(), buildDiscoveryCard(discoveryResult), buildSetupEntryCard(), buildLocalActionsCard()]],
  ];
  const navigation = h('div', { class: 'settings-switcher', role: 'group', 'aria-label': '设置分区' });
  const panels = h('div', { class: 'settings-panels' });
  function selectGroup(key) {
    state.settingsGroup = key;
    for (const item of navigation.children) {
      item.setAttribute('aria-pressed', String(item.dataset.groupButton === key));
    }
    for (const panel of panels.children) panel.hidden = panel.dataset.settingsGroup !== key;
  }
  for (const [key, label, cards] of groups) {
    const id = 'settings-' + key;
    navigation.appendChild(h('button', {
      class: 'settings-choice', type: 'button', 'data-group-button': key, 'aria-controls': id,
      onClick: () => selectGroup(key),
    }, label));
    panels.appendChild(h('section', {
      class: 'settings-group', id, 'data-settings-group': key, 'aria-label': label,
    }, cards));
  }
  selectGroup(state.settingsGroup || 'creation');
  root.append(navigation, panels);
  page.replaceChildren(root);
}

export { renderSettings };
