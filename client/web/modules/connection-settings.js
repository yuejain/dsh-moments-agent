import { state } from "./state.js";
import { fmtDateTime, fmtRelative } from "./format.js";
import { ADAPTER_ZH } from "./labels.js";
import { badge, h, icon } from "./dom.js";
import { describeError, renderModalError, toast } from "./feedback.js";
import { ApiError, api } from "./api.js";
import { refreshCurrent, saveAndReadBack } from "./router.js";
import { normalizeSetupData, setupDoneCount } from "./setup-progress.js";
import { SETUP_STEP_IDS } from "./setup-paths.js";
import { openSetupWizard } from "./setup-wizard.js";

function buildConnectionInfoCard(clientInfoResult) {
  const info = state.client || {};
  const health = state.health || {};
  const configOk = clientInfoResult.status === 'fulfilled';
  const startedAt = info.startedAt ? new Date(info.startedAt * 1000) : null;
  const startupText = startedAt ? fmtDateTime(startedAt.toISOString()) : '—';
  const rows = [
    ['客户端服务', '本机回环静态服务 + /proxy/api/* 代理', true],
    ['客户端版本', info.version ? `v${info.version}` : (configOk ? '—' : '不可读取'), true],
    ['管理 API', info.adminUrl || '—', true],
    ['插件版本', health.version ? `v${health.version}` : '—', true],
    ['数据库', health.database ? `${health.database}（${ADAPTER_ZH[health.database] || health.database}）` : '—', true],
    ['客户端启动', `${startupText}（${fmtRelative(startedAt ? startedAt.toISOString() : null)}）`, true],
    ['令牌文件', info.tokenFile || '—', true],
    ['令牌文件存在', info.tokenFileExists ? '是' : '否', false],
    ['数据目录', info.dataDir || '—', true],
  ];
  const list = h('div', { class: 'info-list' });
  for (const [key, value, mono] of rows) {
    let valueNode;
    if (key === '令牌文件存在') {
      valueNode = h('span', { class: 'info-val' }, info.tokenFileExists ? badge('存在', 'ok') : badge('缺失', 'danger'));
    } else {
      valueNode = h('span', { class: `info-val${mono ? ' mono' : ''}` }, value || '—');
    }
    list.appendChild(h('div', { class: 'info-row' }, h('span', { class: 'info-key' }, key), valueNode));
  }
  return h('section', { class: 'card' },
    h('div', { class: 'card-head' },
      h('div', {}, h('h3', { class: 'card-title' }, icon('wifi'), '连接与运行'), h('p', { class: 'card-sub' }, '当前服务状态')),
    ),
    h('div', { class: 'card-body' },
      list,
      h('div', { class: 'notice' }, icon('lock', 15),
        h('span', {}, '管理令牌只由本地客户端服务从 tokenFile 读取并注入请求头。本页面不显示令牌内容，也不会把令牌写入浏览器存储、日志或截图。'),
      ),
    ),
  );
}

function buildClientConfigCard() {
  const form = state.settingsForm;
  const baseUrlInput = h('input', { class: 'input', type: 'text', value: form.baseUrl, placeholder: 'http://127.0.0.1:18766', spellcheck: 'false' });
  const tokenFileInput = h('input', { class: 'input', type: 'text', value: form.tokenFile, placeholder: 'D:\\...\\data\\admin-token.txt', spellcheck: 'false' });
  const dataDirInput = h('input', { class: 'input', type: 'text', value: form.dataDir, placeholder: 'D:\\...\\data', spellcheck: 'false' });
  baseUrlInput.addEventListener('input', () => { form.baseUrl = baseUrlInput.value; state.clientSettingsDirty = true; });
  tokenFileInput.addEventListener('input', () => { form.tokenFile = tokenFileInput.value; state.clientSettingsDirty = true; });
  dataDirInput.addEventListener('input', () => { form.dataDir = dataDirInput.value; state.clientSettingsDirty = true; });
  const errorSlot = h('div');
  const saveBtn = h('button', { class: 'btn btn-primary', type: 'button' }, icon('check', 16), '保存客户端配置');
  saveBtn.addEventListener('click', async () => {
    errorSlot.replaceChildren();
    const baseUrl = baseUrlInput.value.trim();
    if (baseUrl && !/^http:\/\/(127\.0\.0\.1|localhost|\[::1\])(:\d{1,5})?(\/.*)?$/i.test(baseUrl)) {
      renderModalError(errorSlot, new ApiError('INVALID_BASE_URL', '管理 API 地址只允许 http 回环地址（127.0.0.1 / localhost / ::1）。', { kind: 'business' }));
      return;
    }
    saveBtn.disabled = true;
    saveBtn.replaceChildren(h('span', { class: 'spinner' }), '保存中…');
    try {
      const {result, saved:nextConfig} = await saveAndReadBack(
        () => api.saveClientConfig({ baseUrl, tokenFile: tokenFileInput.value.trim(), dataDir: dataDirInput.value.trim() }),
        () => api.clientConfig(), (saved, response) => response && ['baseUrl','tokenFile','dataDir'].every(key => saved[key] === response[key]));
      state.clientConfig = nextConfig;
      state.settingsForm = { baseUrl: nextConfig.baseUrl, tokenFile: nextConfig.tokenFile, dataDir: nextConfig.dataDir };
      state.clientSettingsDirty = false;
      toast('客户端配置已保存', (result && result.message) || '配置写入 client/moments-client.json（不含令牌）。', 'success');
      if (result?.restartRequired) toast('数据目录将在重启后启用', '已保存新路径；当前执行器继续使用原数据目录，请退出并重新启动客户端。', 'warn', { duration: 7000 });
      if (result?.modeSyncRequired) toast('请同步发表模式', '连接已切换，执行器保持仅准备；请在发表模式卡重新应用所需模式。', 'warn');
      await refreshCurrent(true);
    } catch (error) {
      renderModalError(errorSlot, error);
    } finally {
      saveBtn.disabled = false;
      saveBtn.replaceChildren(icon('check', 16), '保存客户端配置');
    }
  });
  return h('section', { class: 'card' },
    h('div', { class: 'card-head' },
      h('div', {}, h('h3', { class: 'card-title' }, icon('settings'), '客户端配置'), h('p', { class: 'card-sub' }, '保存本机连接配置')),
    ),
    h('div', { class: 'card-body' },
      h('div', { class: 'field' }, h('label', { class: 'field-label' }, h('span', {}, '管理 API 地址 baseUrl')), baseUrlInput),
      h('div', { class: 'field' }, h('label', { class: 'field-label' }, h('span', {}, '令牌文件 tokenFile')), tokenFileInput),
      h('div', { class: 'field' }, h('label', { class: 'field-label' }, h('span', {}, '数据目录 dataDir')), dataDirInput),
      errorSlot,
      h('div', { class: 'form-footer' },
        h('p', { class: 'form-note' }, '地址和令牌路径保存后立即用于后续请求；内置执行器的数据目录变更需重启。此处只保存令牌路径。'),
        saveBtn,
      ),
    ),
  );
}

function buildSetupEntryCard() {
  const data = state.setup.data || normalizeSetupData(null);
  const done = setupDoneCount();
  const total = SETUP_STEP_IDS.length;
  const percent = Math.round((done / total) * 100);
  const available = state.setup.available !== false;
  const card = h('section', { class: 'card' },
    h('div', { class: 'card-head' },
      h('div', {}, h('h3', { class: 'card-title' }, icon('compass'), '配置引导'), h('p', { class: 'card-sub' }, '查看或重新打开配置引导')),
      data.completed ? badge('已完成', 'ok') : badge(`${done}/${total}`, 'primary'),
    ),
    h('div', { class: 'card-body' },
      h('div', { class: 'setup-entry-progress' },
        h('div', { class: 'setup-progress-track', role: 'progressbar', 'aria-valuemin': '0', 'aria-valuemax': String(total), 'aria-valuenow': String(done) },
          h('i', { style: { width: `${percent}%` } }),
        ),
        h('span', {}, `${percent}%`),
      ),
      h('p', { class: 'card-sub', style: { marginTop: '8px' } }, data.completed
        ? `上次完成于 ${data.completedAt ? fmtDateTime(data.completedAt) : '—'}。可以随时重看命令与错误速查。`
        : '首次启动会自动弹出向导；也可以现在打开完整教程：程序 / 模型 / WeChatAgent / 账号 / 执行器 / 完整配置 / 演练 / 发表。'),
      h('div', { class: 'setup-entry-actions' },
        h('a', { class: 'btn btn-outline btn-sm', href: '#/setup' }, icon('compass', 14), '重新打开配置教程'),
        h('button', { class: 'btn btn-ghost btn-sm', type: 'button', onclick: () => openSetupWizard(0) }, icon('play', 14), '打开首次向导'),
      ),
      available ? null : h('div', { class: 'notice warn', style: { marginTop: '12px' } }, icon('alert', 15),
        h('span', {}, `配置进度接口不可用：${describeError(state.setup.error).title}。教程可阅读，但勾选进度暂时无法保存。`),
      ),
    ),
  );
  return card;
}

export { buildClientConfigCard, buildConnectionInfoCard, buildSetupEntryCard };
