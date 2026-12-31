import { $, h, pageSkeleton } from "./dom.js";
import { api, request } from "./api.js";
import { buildErrorCard, describeError, isConnError } from "./feedback.js";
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

import { buildThinkingCard } from "./model-settings.js";

// Each group owns its data. Hidden groups keep form state, but never start work on first paint.
const groups = {
  creation: ['创作与模型', {
    model: () => request('/proxy/api/thinking-api'), persona: api.persona, writing: api.writingSkills,
  }],
  memory: ['社交记忆', { chat: api.chatMemory }],
  publishing: ['发表与调度', { config: api.config, status: api.status, automation: api.automation }],
  desktop: ['桌面执行器', { config: api.config, health: api.health, executor: api.executorInfo }],
  local: ['本机与连接', {
    client: api.clientInfo, localConfig: api.clientConfig, discovery: api.discovery,
    setup: api.setupState, health: api.health,
  }],
};

function cardsFor(key, data, pendingModel) {
  const value = item => item?.status === 'fulfilled' ? item.value : null;
  if (key === 'creation') {
    if (value(data.persona)) state.persona = data.persona.value;
    return [pendingModel || buildThinkingCard(data.model), buildPersonaCard(data.persona), buildWritingSkillsCard(data.writing)];
  }
  if (key === 'memory') return [buildChatMemoryCard(data.chat), buildMemoryCard()];
  if (value(data.config)) state.config = data.config.value;
  if (data.health) state.health = value(data.health);
  if (key === 'publishing') {
    // A failed read must never enable changes using a stale publish mode.
    for (const required of [data.config, data.status]) {
      if (required.status === 'rejected') throw required.reason;
    }
    state.status = data.status.value;
    state.approvals = state.status.pendingApprovals || [];
    return [buildPublishModeCard(), buildControlPanelCard(), buildAutonomyScheduleCard(data.automation)];
  }
  if (key === 'desktop') {
    if (data.config.status === 'rejected') throw data.config.reason;
    return [buildDesktopConnectionCard(data.executor), buildInputModeCard(data.executor)];
  }
  if (value(data.client)) state.client = data.client.value;
  if (data.localConfig.status === 'rejected') throw data.localConfig.reason;
  const cfg = data.localConfig.value;
  state.clientConfig = cfg;
  if (!state.clientSettingsDirty) {
    state.settingsForm = { baseUrl: cfg.baseUrl || '', tokenFile: cfg.tokenFile || '', dataDir: cfg.dataDir || '' };
  }
  state.setup.available = data.setup.status === 'fulfilled';
  state.setup.error = data.setup.reason || null;
  if (state.setup.available || !state.setup.data) state.setup.data = normalizeSetupData(value(data.setup));
  return [buildConnectionInfoCard(data.client), buildClientConfigCard(), buildDiscoveryCard(data.discovery),
    buildSetupEntryCard(), buildLocalActionsCard()];
}

async function renderSettings(token) {
  if (token !== session.renderSeq) return;
  const page = $('#page');
  const pendingModel = page.querySelector('#text-model-settings[data-dirty="true"]');
  const navigation = h('div', { class: 'settings-switcher', role: 'group', 'aria-label': '设置分区' });
  const panels = h('div', { class: 'settings-panels' });
  const root = h('div', { class: 'page' }, navigation, panels);
  const loads = new Map();

  async function load(key, panel) {
    const entries = Object.entries(groups[key][1]);
    const results = await Promise.allSettled(entries.map(([, read]) => read()));
    if (!root.isConnected || state.exited) return;
    const data = Object.fromEntries(entries.map(([name], i) => [name, results[i]]));
    const errors = results.filter(item => item.status === 'rejected').map(item => item.reason);
    if (state.settingsGroup === key) {
      const connection = errors.find(isConnError);
      setBanner(connection || null);
      if (connection) setConnection('error', describeError(connection).title);
      else if (errors.length) setConnection('warn', '部分数据异常');
      else setConnection('ok', '已连接');
    }
    const cards = cardsFor(key, data, pendingModel);
    updateChromeData();
    panel.replaceChildren(...cards);
  }

  function selectGroup(key) {
    state.settingsGroup = key;
    for (const item of navigation.children) {
      item.setAttribute('aria-pressed', String(item.dataset.groupButton === key));
    }
    for (const panel of panels.children) panel.hidden = panel.dataset.settingsGroup !== key;
    if (!loads.has(key)) {
      const panel = panels.querySelector('#settings-' + key);
      panel.replaceChildren(pageSkeleton());
      const retry = () => { loads.delete(key); selectGroup(key); };
      loads.set(key, load(key, panel).catch(error => {
        if (root.isConnected) panel.replaceChildren(buildErrorCard(error, { onRetry: retry }));
      }));
    }
    return loads.get(key);
  }

  for (const [key, [label]] of Object.entries(groups)) {
    const id = 'settings-' + key;
    navigation.appendChild(h('button', {
      class: 'settings-choice', type: 'button', 'data-group-button': key, 'aria-controls': id,
      onClick: () => selectGroup(key),
    }, label));
    panels.appendChild(h('section', {
      class: 'settings-group', id, 'data-settings-group': key, 'aria-label': label,
    }));
  }
  page.replaceChildren(root);
  await selectGroup(Object.hasOwn(groups, state.settingsGroup) ? state.settingsGroup : 'creation');
}

export { renderSettings };
