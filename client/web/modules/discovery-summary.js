import { badge, copyButton, h, icon } from "./dom.js";
import { modalRow, modalSection } from "./modal.js";

/* -------------------------- 自动配置插件（推荐） --------------------------
 * 首次配置第 06 步的卡片：
 * - 「检测本机环境」只调用只读预览端点（GET；指定 profile 时用 apply=false），不写文件；
 * - 「写入配置（先备份）」必须经过 openModal 二次确认，由后端串行备份 + 原子写入；
 * - 状态只服务这张卡片（含未提交的 profile 输入），不写入 setup-state，也不自动执行；
 * - 所有动态数据只用 h()/textContent 渲染，禁止 innerHTML 拼接。
 * ---------------------------------------------------------------------- */
const autoConfigView = {
  status: 'idle', // idle | loading | ready | error
  summary: null,
  error: null,
  result: null,
  profileName: '',
};

// 核心模块 public_summary 中可能新增的探测字段，只做展示用中文标签。
const AUTO_CONFIG_EXTRA_LABELS = {
  availableProfiles: '可用 profile',
  patchExisted: '已有配置文件',
  dataDirSource: 'dataDir 来源',
  desktopAccountAction: '执行器账号文件动作',
  pluginRoot: '插件位置',
};

function autoConfigModelText(detected) {
  const llm = autoConfigPlainObject(detected.llm);
  const provider = detected.provider || llm.provider || '';
  const model = detected.model || llm.model || '';
  if (provider && model) return `${provider} / ${model}`;
  return model || provider || null;
}

const AUTO_CONFIG_FACTS = [
  { key: 'profile', label: 'DSH profile', pick: (summary, detected) => summary.profile || detected.profile },
  { key: 'patchPath', label: '配置文件', pick: (summary) => summary.patchPath },
  {
    key: 'existed',
    label: '插件条目',
    pick: (summary) => {
      if (summary.existed === true) return '已有条目 → 整块替换';
      if (summary.existed === false) return '没有条目 → 追加到末尾';
      return null;
    },
  },
  { key: 'pluginRoot', label: '插件位置', pick: (_summary, detected) => detected.pluginRoot || detected.pluginPath || detected.packageRoot },
  { key: 'dataDir', label: '数据目录', pick: (summary, detected) => detected.dataDir || summary.dataDir },
  {
    key: 'readerBaseUrl',
    label: 'Reader 地址',
    pick: (_summary, detected) => detected.readerBaseUrl
      || (detected.wechatAgent && detected.wechatAgent.readerBaseUrl) || detected.readerUrl || detected.readerURL,
  },
  {
    key: 'hookBaseUrl',
    label: 'Hook 地址',
    pick: (_summary, detected) => detected.hookBaseUrl
      || (detected.wechatAgent && detected.wechatAgent.hookBaseUrl) || detected.hookUrl || detected.hookURL,
  },
  {
    key: 'account',
    label: '微信账号（掩码）',
    pick: (_summary, detected) => detected.account
      || (detected.wechatAgent && (detected.wechatAgent.account || detected.wechatAgent.ownerWxid)) || detected.ownerWxid,
  },
  { key: 'model', label: '模型', pick: (_summary, detected) => autoConfigModelText(detected) },
  { key: 'desktopAccountPath', label: '执行器账号文件', pick: (summary, detected) => detected.desktopAccountPath || summary.desktopAccountPath },
];

function autoConfigText(value) {
  if (value === null || value === undefined || value === '') return '—';
  if (typeof value === 'boolean') return value ? '是' : '否';
  if (Array.isArray(value)) return value.length ? value.map((item) => autoConfigText(item)).join('、') : '—';
  if (typeof value === 'object') {
    try { return JSON.stringify(value); } catch { return '—'; }
  }
  return String(value);
}

function autoConfigPlainObject(value) {
  return value && typeof value === 'object' && !Array.isArray(value) ? value : {};
}

function autoConfigFacts(summary) {
  const detected = autoConfigPlainObject(summary && summary.detected);
  const rows = [];
  const used = new Set();
  for (const fact of AUTO_CONFIG_FACTS) {
    let value = null;
    try { value = fact.pick(summary, detected); } catch { value = null; }
    used.add(fact.key);
    const text = autoConfigText(value);
    if (text !== '—') rows.push({ label: fact.label, value: text });
  }
  // 契约外新增的检测字段也展示出来；嵌套对象不铺开，避免界面被长 JSON 淹没。
  for (const [key, value] of Object.entries(detected)) {
    if (used.has(key)) continue;
    if (value && typeof value === 'object' && !Array.isArray(value)) continue;
    const text = autoConfigText(value);
    if (text !== '—') rows.push({ label: AUTO_CONFIG_EXTRA_LABELS[key] || key, value: text });
  }
  return rows;
}

function autoConfigStatusBadge() {
  const view = autoConfigView;
  if (view.status === 'loading') return badge('检测中', 'primary');
  if (view.status === 'error') return badge('检测失败', 'danger');
  const summary = autoConfigPlainObject(view.summary);
  const errors = Array.isArray(summary.errors) ? summary.errors : [];
  if (Object.keys(autoConfigPlainObject(view.result)).length > 0) return badge('已写入 · 待重启', 'warn');
  if (Object.keys(summary).length > 0) return badge(errors.length > 0 ? '需要处理' : '检测完成 · 未写入', errors.length > 0 ? 'danger' : 'ok');
  return badge('未检测', 'muted');
}

function buildAutoConfigGrid(rows) {
  return h('div', { class: 'auto-config-grid' },
    rows.map((row) => h('div', { class: 'auto-config-row' },
      h('span', { class: 'auto-config-key' }, row.label),
      h('span', { class: 'auto-config-val' }, row.value),
    )));
}

function buildAutoConfigMessages(items, tone, label) {
  const values = (Array.isArray(items) ? items : []).map((item) => autoConfigText(item)).filter((text) => text !== '—');
  if (values.length === 0) return null;
  return h('div', { class: `auto-config-messages ${tone}` },
    h('div', { class: 'auto-config-messages-title' }, icon(tone === 'danger' ? 'alert' : 'info', 13), label),
    h('ul', {}, values.map((text) => h('li', {}, text))),
  );
}

function buildAutoConfigBlock(summary) {
  const block = typeof summary.block === 'string' ? summary.block : '';
  if (!block) return null;
  const pre = h('pre', { class: 'auto-config-pre' });
  pre.textContent = block; // 只读文本预览；不解析 YAML，也不拼 HTML
  return h('details', { class: 'auto-config-block' },
    h('summary', {}, '展开将要写入的 YAML 条目（只读；含路径，不含令牌）'),
    pre,
  );
}

function buildAutoConfigApplied(result = autoConfigView.result, summary = autoConfigView.summary) {
  const applied = autoConfigPlainObject(result);
  const summaryBackup = autoConfigPlainObject(summary).backupPath;
  const rawBackup = applied.backupPath || summaryBackup || '';
  const backupPath = autoConfigText(rawBackup) !== '—' ? String(rawBackup) : '';
  const clientConfig = autoConfigPlainObject(applied.clientConfig);
  return h('div', { class: 'auto-config-applied' },
    h('div', { class: 'auto-config-applied-head' }, icon('check', 16),
      h('strong', {}, '配置已写入，但还没有生效'),
      badge('需重启 DSH', 'warn')),
    h('p', { class: 'auto-config-applied-text' }, '请完全退出并重新启动 DSH（或在 DSH 中重载 dsh-moments-agent 插件）后，新配置才会被读取。本向导不会替你重启 DSH，也不会假装已生效。'),
    backupPath
      ? h('div', { class: 'auto-config-backup' },
        h('span', { class: 'auto-config-backup-label' }, '备份文件'),
        h('code', {}, backupPath),
        copyButton(() => backupPath, { label: '复制路径', size: 'sm' }))
      : h('p', { class: 'auto-config-warn-text' }, '后端没有返回备份路径；请先到 profile 目录确认 .bak 文件存在，再重启 DSH。'),
    clientConfig.updated === true
      ? modalSection('客户端连接配置（已自动更新）', h('div', { class: 'modal-rows' },
        modalRow('baseUrl', h('span', { class: 'mono' }, autoConfigText(clientConfig.baseUrl))),
        modalRow('tokenFile', h('span', { class: 'mono' }, autoConfigText(clientConfig.tokenFile))),
        modalRow('dataDir', h('span', { class: 'mono' }, autoConfigText(clientConfig.dataDir))),
      ))
      : null,
    clientConfig.updated === false
      ? h('p', { class: 'auto-config-warn-text' }, '客户端连接配置没有自动更新（没有从检测结果确定插件 dataDir）；请到「设置 → 客户端配置」手动填写令牌路径与数据目录。')
      : null,
    h('p', { class: 'auto-config-hint' }, icon('info', 13),
      h('span', {}, '回退方式：先关闭 DSH，把上面这个 .bak 文件复制回 cordis.patch.yml（或删掉新增的插件条目），再重新启动 DSH。')),
  );
}

export { autoConfigFacts, autoConfigModelText, autoConfigPlainObject, autoConfigStatusBadge, autoConfigText, autoConfigView, buildAutoConfigApplied, buildAutoConfigBlock, buildAutoConfigGrid, buildAutoConfigMessages };
