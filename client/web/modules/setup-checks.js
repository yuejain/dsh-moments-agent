import { $, h, icon } from "./dom.js";
import { session, state } from "./state.js";
import { api } from "./api.js";
import { updateChromeData } from "./chrome.js";
import { describeError, isConnError, toast } from "./feedback.js";
import { fmtDateTime, fmtRelative, modeText } from "./format.js";
import { closeSetupWizard } from "./setup-wizard.js";
import { selectSetupStep, setupStepById } from "./setup-progress.js";

function renderSetupCheckSlot() {
  const host = $('#setup-check-slot');
  if (!host) return;
  host.replaceChildren(buildSetupSelfCheckCard());
}

async function runSetupSelfCheck(readings = null) {
  const check = state.setup.check;
  if (check.status === 'loading') return;
  check.status = 'loading';
  check.error = null;
  renderSetupCheckSlot();
  const token = session.renderSeq;
  const use = (item, read) => item?.status === 'fulfilled' ? item.value : read();
  const results = await Promise.allSettled([
    readings?.health && state.client ? state.client : api.clientInfo(),
    use(readings?.health, api.health), use(readings?.status, api.status), api.config(), api.executorInfo(),
  ]);
  const [infoRes, healthRes, statusRes, configRes, executorRes] = results;
  const errors = results.filter((item) => item.status === 'rejected').map((item) => item.reason);
  const info = infoRes.status === 'fulfilled' ? infoRes.value : null;
  const health = healthRes.status === 'fulfilled' ? healthRes.value : null;
  const status = statusRes.status === 'fulfilled' ? statusRes.value : null;
  const config = configRes.status === 'fulfilled' ? configRes.value : null;
  if (token === session.renderSeq) {
    if (info) state.client = info;
    if (health && !readings?.health) state.health = health;
    if (status && !readings?.status) state.status = status;
    if (config) state.config = config;
    updateChromeData();
  }
  check.status = 'ready';
  check.at = Date.now();
  check.error = errors.find(isConnError) || null;
  check.data = computeSetupChecks({ info, health, status, config, errors, executor: executorRes.status === 'fulfilled' ? executorRes.value : null });
  renderSetupCheckSlot();
  if (state.setup.check.error) {
    const infoText = describeError(state.setup.check.error);
    toast('环境自检发现连接问题', `${infoText.title}：${infoText.detail}${infoText.code ? `（${infoText.code}）` : ''}`, 'warn', { duration: 6000 });
  }
}

function computeSetupChecks({ info, health, status, config, errors, executor }) {
  const checks = [];
  const add = (check) => checks.push(check);
  const control = (status && status.control) || {};
  const desktop = (health && health.desktopExecutor) || {};
  const desktopDetails = { ...(desktop.details || {}), ...((executor && executor.health) || {}) };
  const desktopConfig = (config && config.desktopExecutor) || {};
  const wechat = (health && health.wechatAgent) || {};
  const wechatConfig = (config && config.wechatAgent) || {};
  const readerOff = wechatConfig.enabled === false || wechat.status === 'not_configured';
  const mode = control.publishMode || control.effectivePublishMode || (health && health.publishMode) || '';

  add({
    id: 'client', name: '本地客户端服务', tone: info ? 'ok' : 'fail',
    summary: info ? `v${info.version || '—'}` : '不可读取',
    reason: info ? `服务运行于 ${info.adminUrl || '本机'}；页面服务正常。` : '无法读取 /api/client/info，页面可能来自缓存或本地服务异常。',
    facts: info ? [`数据目录：${info.dataDir || '—'}`, `启动时间：${info.startedAt ? fmtDateTime(new Date(info.startedAt * 1000).toISOString()) : '—'}`] : [],
    stepId: 'plugin',
  });
  add({
    id: 'token', name: '管理令牌文件', tone: info ? (info.tokenFileExists ? 'ok' : 'fail') : 'fail',
    summary: info ? (info.tokenFileExists ? '存在' : '缺失') : '不可读取',
    reason: info ? (info.tokenFileExists ? '客户端只从文件读取令牌并在服务端注入；浏览器拿不到 token。' : 'tokenFile 指向的文件不存在，连接请求会返回 TOKEN_MISSING。') : '无法读取客户端信息。',
    facts: info ? [`路径：${info.tokenFile || '—'}`] : [],
    stepId: 'plugin',
  });
  add({
    id: 'admin', name: '插件管理 API', tone: health ? 'ok' : 'fail',
    summary: health ? `v${health.version || '—'}` : '不可用',
    reason: health ? `插件 ${health.plugin || 'dsh-moments-agent'} 已响应；管理 API 已连接。` : '无法读取 /proxy/api/health；检查插件是否加载、18766 是否监听。',
    facts: health ? [`DSH 版本：${health.dshVersion || '未上报'}`, `检查时间：${fmtRelative(health.checkedAt)}`] : [],
    stepId: 'plugin',
  });
  const dbStatus = health && health.database ? health.database : 'unknown';
  add({
    id: 'database', name: '数据库', tone: dbStatus === 'ok' ? 'ok' : dbStatus === 'unknown' ? 'fail' : 'fail',
    summary: dbStatus === 'ok' ? '正常' : dbStatus,
    reason: dbStatus === 'ok' ? 'SQLite 本地数据库可用，任务与审计可持久化。' : '数据库不可用；检查 Node 版本（需支持 node:sqlite）与 data/moments.sqlite 权限。',
    stepId: 'plugin',
  });
  const llmStatus = health && health.llm ? health.llm.status : 'unavailable';
  add({
    id: 'llm', name: '模型 / LLM', tone: llmStatus === 'ok' ? 'ok' : llmStatus === 'degraded' ? 'warn' : 'fail',
    summary: llmStatus === 'ok' ? '可用' : llmStatus,
    reason: (health && health.llm && health.llm.message) || '模型状态未知；创作/审核会失败。',
    stepId: 'model',
  });
  const wechatStatus = wechat.status || 'unavailable';
  const wechatTone = wechatStatus === 'ok' ? 'ok' : wechatStatus === 'degraded' ? 'warn' : 'fail';
  add({
    id: 'wechat', name: 'WeChatAgent（可选）', tone: readerOff ? 'ok' : wechatTone,
    summary: wechatStatus === 'ok' ? '账号一致' : (readerOff ? '未启用' : wechatStatus),
    reason: wechatStatus === 'ok'
      ? 'Reader 与 Hook 已通过账号一致性核验。'
      : (readerOff
        ? '桌面执行器可直接核对登录账号。启用社交记忆时再连接 Reader。'
        : (wechat.message || 'WeChatAgent 不可用，检查实际 Reader/Hook 地址与登录状态。')),
    facts: [wechat.details && wechat.details.version ? `Hook 版本：${wechat.details.version}` : '', wechatConfig.readerBaseUrl ? `Reader：${wechatConfig.readerBaseUrl}` : '', wechatConfig.hookBaseUrl ? `Hook：${wechatConfig.hookBaseUrl}` : ''].filter(Boolean),
    stepId: 'wechatagent',
  });
  const desktopEnabled = desktopConfig.enabled === true;
  const desktopStatus = desktop.status || 'unavailable';
  let desktopTone = 'fail';
  if (!desktopEnabled) desktopTone = 'warn';
  else if (desktopStatus === 'ok' || desktopStatus === 'degraded') desktopTone = 'ok';
  add({
    id: 'executor', name: '桌面执行器', tone: desktopTone,
    summary: !desktopEnabled ? '未启用' : (desktopStatus === 'unavailable' ? '不可用' : `${desktopDetails.mode || '—'}${desktopDetails.allowPublish ? ' · 允许发表' : ' · 仅准备'}`),
    reason: !desktopEnabled
      ? 'desktopExecutor.enabled=false：无法准备朋友圈，也无法真实发布。'

      : (desktopStatus === 'unavailable'
        ? (desktop.message || '执行器不可达，检查 18765 与 tokenFile。')
        : `${desktop.message || '执行器已响应'}${desktopDetails.wechatInstalled === false ? '；微信未检测到' : ''}`),
    facts: desktopEnabled ? [
      `mode：${desktopDetails.mode || '—'}`,
      `allowPublish：${desktopDetails.allowPublish ? 'true' : 'false'}`,
      `wechatInstalled：${desktopDetails.wechatInstalled ? 'true' : 'false'}`,
      executor && executor.embedded ? `内置服务 PID：${executor.pid}；端口：${executor.port}` : '内置诊断不可用，请更新并重启 EXE；不据此判断管理员/OCR 已就绪。',
    ] : ['设置 desktopExecutor.enabled=true 后，重启客户端刷新本项。'],
    stepId: 'executor',
  });
  const direct = executor && executor.embedded ? executor.health || {} : null;
  const wechatDesktop = executor && executor.status || {};
  add({ id: 'desktop-input', name: '管理员与 OCR',
    tone: direct ? (direct.adminPrivilege && direct.ocrAvailable ? 'ok' : 'fail') : 'warn',
    summary: direct ? `管理员=${Boolean(direct.adminPrivilege)} · OCR=${Boolean(direct.ocrAvailable)}` : '等待新版内置诊断',
    reason: '从客户端同进程执行器读取真实状态；不会点击、输入或打开微信编辑器。',
    facts: direct ? [`输入：${executor.inputMode === 'quiet' ? '隐身接力（实验性）' : executor.inputMode === 'background' ? '后台输入（实验性）' : '前台鼠标'}`, `后台截图：${executor.backgroundCapture ? '启用' : '未启用'}`, `驱动：${direct.driver || '未知'}`, `预期账号已配置：${Boolean(executor.accountConfigured)}`] : [], stepId: 'executor' });
  const interactive = wechatDesktop.running && wechatDesktop.loggedIn && wechatDesktop.interactive && !wechatDesktop.locked;
  add({ id: 'desktop-session', name: '微信与交互桌面', tone: direct ? (interactive ? 'ok' : 'fail') : 'warn',
    summary: direct ? (interactive ? '已登录、可交互' : '运行/登录/锁屏条件未满足') : '未知',
    reason: '需要微信登录且桌面未锁定。', stepId: 'executor' });
  const actualVersion = direct && direct.wechatVersion;
  const versionMatches = Boolean(actualVersion && wechatDesktop.supported);
  add({ id: 'desktop-version', name: '微信版本适配', tone: versionMatches ? 'ok' : 'warn',
    summary: actualVersion ? `检测：${actualVersion}` : '待检测',
    reason: versionMatches ? '执行器支持当前微信版本和输入模式。' : '请检查微信版本、输入模式及账号来源。',
    facts: direct && executor.inputMode !== 'quiet' ? [`声明基线：${executor.declaredVersion || '未设置'}`] : [], stepId: 'executor' });
  add({
    id: 'publish-mode', name: '发布模式', tone: ['APPROVAL_REQUIRED', 'POLICY_AUTONOMOUS'].includes(mode) ? 'ok' : mode === 'PREPARE_ONLY' ? 'warn' : 'fail',
    summary: mode ? modeText(mode) : '未知',
    reason: mode === 'APPROVAL_REQUIRED'
      ? '审批后发表：每条内容需要有效审批。' : mode === 'POLICY_AUTONOMOUS' ? '不审批直接发表：已审核内容无需逐条审批；保留其他发表门禁。'
      : mode === 'PREPARE_ONLY'
        ? '仅准备：可以演练准备流程，发表按钮被禁用，不会真实发布。'
        : '当前发布模式不允许真实发布；请按第 06 步检查配置。',
    stepId: 'config',
  });
  add({
    id: 'control', name: '暂停 / Kill Switch', tone: control.killSwitch ? 'fail' : control.paused ? 'warn' : 'ok',
    summary: control.killSwitch ? 'Kill Switch 启用' : control.paused ? '已暂停' : '正常',
    reason: control.killSwitch ? '所有创作、准备与发表被阻止；先解除 Kill Switch。' : control.paused ? '系统暂停中；恢复后才能继续准备/发表。' : '控制状态正常，无全局熔断。',
    stepId: 'approval',
  });
  add({
    id: 'account', name: '当前账号', tone: status && status.accountId ? 'ok' : 'warn',
    summary: status && status.accountId ? `${status.accountId.slice(0, 7)}…${status.accountId.slice(-4)}` : '未确认',
    reason: status && status.accountId ? '审批与发布尝试会绑定该账号；切换账号后必须重新审批。' : '没有读取到账号；真实发布前必须确认 WeChatAgent / 执行器账号一致。',
    stepId: 'account',
  });
  if (state.setup.available === false) {
    add({
      id: 'setup-state', name: '配置进度接口', tone: 'fail',
      summary: '不可用',
      reason: `GET /api/client/setup-state 失败：${describeError(state.setup.error).detail}`,
      stepId: 'plugin',
    });
  } else {
    add({
      id: 'setup-state', name: '配置进度接口', tone: 'ok',
      summary: '可用',
      reason: 'setup-state 可读写；勾选进度会持久化到 client/setup-state.json。',
      stepId: 'plugin',
    });
  }
  return checks;
}

function buildSetupSelfCheckCard() {
  const check = state.setup.check;
  const card = h('section', { class: 'card setup-check-card', id: 'setup-self-check' });
  const headActions = h('div', { class: 'setup-check-actions' });
  if (check.status === 'ready' && check.at) {
    headActions.appendChild(h('span', { class: 'setup-check-at' }, `检测于 ${fmtRelative(new Date(check.at).toISOString())}`));
  }
  const rerun = h('button', { class: 'btn btn-ghost btn-sm', type: 'button', disabled: check.status === 'loading' },
    check.status === 'loading' ? h('span', { class: 'spinner' }) : icon('refresh', 14), '重新检测');
  rerun.addEventListener('click', () => runSetupSelfCheck());
  headActions.appendChild(rerun);
  card.appendChild(h('div', { class: 'card-head' },
    h('div', {}, h('h3', { class: 'card-title' }, icon('shield'), '环境自检'), h('p', { class: 'card-sub' }, '检查插件、账号和执行器状态')),
    headActions,
  ));
  const body = h('div', { class: 'card-body' });
  if (check.status === 'idle' || check.status === 'loading') {
    const sk = h('div', { class: 'setup-check-loading' });
    for (let i = 0; i < 6; i += 1) sk.appendChild(h('div', { class: 'skeleton sk-line' }));
    body.appendChild(sk);
    card.appendChild(body);
    return card;
  }
  if (check.error) {
    body.appendChild(h('div', { class: 'notice danger' }, icon('alert', 15),
      h('span', {}, `${describeError(check.error).title}：${describeError(check.error).detail}${describeError(check.error).code ? `（${describeError(check.error).code}）` : ''}。下面的关卡按真实结果展示，不会补成通过。`),
    ));
  }
  const checks = Array.isArray(check.data) ? check.data : [];
  const okCount = checks.filter((item) => item.tone === 'ok').length;
  const warnCount = checks.filter((item) => item.tone === 'warn').length;
  const failCount = checks.filter((item) => item.tone === 'fail').length;
  body.appendChild(h('div', { class: 'setup-check-summary' },
    h('span', { class: 'badge badge-ok' }, `通过 ${okCount}`),
    h('span', { class: 'badge badge-warn' }, `需注意 ${warnCount}`),
    h('span', { class: 'badge badge-danger' }, `未通过 ${failCount}`),
    h('span', { class: 'setup-check-note' }, '「需人工确认」的项不会被自动判定为通过。'),
  ));
  const grid = h('div', { class: 'setup-check-grid' });
  for (const item of checks) grid.appendChild(buildSetupCheckItem(item));
  body.appendChild(grid);
  card.appendChild(body);
  return card;
}

function buildSetupCheckItem(item) {
  const iconName = item.tone === 'ok' ? 'check' : item.tone === 'warn' ? 'alert' : 'x';
  return h('details', { class: `setup-check-item tone-${item.tone}` },
    h('summary', {},
      h('span', { class: 'setup-check-item-head' },
        h('span', { class: 'setup-check-icon' }, icon(iconName, 14)),
        h('span', { class: 'setup-check-name' }, item.name),
        h('span', { class: `badge badge-${item.tone === 'ok' ? 'ok' : item.tone === 'warn' ? 'warn' : 'danger'}` }, item.tone === 'ok' ? '通过' : item.tone === 'warn' ? '注意' : '未通过'),
        icon('chevron', 12),
      ),
      h('span', { class: 'setup-check-summary-text' }, item.summary || '—'),
    ),
    h('div', { class: 'setup-check-more' },
      h('p', { class: 'setup-check-reason' }, item.reason || ''),
      (item.facts && item.facts.length > 0) ? h('ul', { class: 'setup-check-facts' }, item.facts.map((fact) => h('li', {}, fact))) : null,
      item.stepId ? h('button', {
        class: 'setup-check-link',
        type: 'button',
        onclick: () => {
          if (state.setup.wizardOpen) closeSetupWizard({ skipped: false });
          selectSetupStep(item.stepId, { scroll: true });
        },
      }, `查看 ${setupStepById(item.stepId).letter} 步`, icon('arrow-right', 12)) : null,
    ),
  );
}

export { buildSetupSelfCheckCard, computeSetupChecks, renderSetupCheckSlot, runSetupSelfCheck };
