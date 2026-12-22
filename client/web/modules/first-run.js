import { session, state } from "./state.js";
import { FIRST_RUN_DISMISS_PREFIX, FIRST_RUN_POLL_INTERVAL_MS, FIRST_RUN_POLL_LIMIT } from "./routes.js";
import { api } from "./api.js";
import { autoConfigFacts, autoConfigPlainObject, autoConfigText, buildAutoConfigApplied, buildAutoConfigBlock, buildAutoConfigGrid, buildAutoConfigMessages } from "./discovery-summary.js";
import { normalizeSetupData, selectSetupStep, setupPersistErrorToast } from "./setup-progress.js";
import { h, icon } from "./dom.js";
import { describeError, toast } from "./feedback.js";
import { openModal } from "./modal.js";
import { confirmAutoConfigureApply } from "./discovery-actions.js";

/* -------------------- 首次启动自动配置引导（欢迎 Modal） -------------------- */
// 只读检测可以自动开始并自动弹出；任何写入都必须经过 confirmAutoConfigureApply 的二次确认。
// 接口不可用时降级为手工教程提示，不阻塞进入应用，也不静默写文件。

function firstRunDismissKey() {
  const version = (state.client && state.client.version) || 'unknown';
  return `${FIRST_RUN_DISMISS_PREFIX}${version}`;
}

function firstRunWelcomeDismissed() {
  try { return window.localStorage.getItem(firstRunDismissKey()) === '1'; } catch { return false; }
}

function rememberFirstRunDismiss() {
  state.firstrun.dismissedThisSession = true;
  try { window.localStorage.setItem(firstRunDismissKey(), '1'); } catch { /* 隐私模式：仅本次会话不再弹 */ }
}

async function loadFirstRunInfo({ refresh = false } = {}) {
  if (state.firstrun.loading && state.firstrun.promise) return state.firstrun.promise;
  state.firstrun.loading = true;
  const promise = (async () => {
    try {
      const payload = await api.firstRun(refresh);
      state.firstrun.info = autoConfigPlainObject(payload);
      state.firstrun.error = null;
      return state.firstrun.info;
    } catch (error) {
      state.firstrun.error = error;
      return null;
    } finally {
      state.firstrun.loading = false;
      state.firstrun.promise = null;
    }
  })();
  state.firstrun.promise = promise;
  return promise;
}

function firstRunPending(info) {
  const hasApplied = Object.keys(autoConfigPlainObject(state.firstrun.applied)).length > 0;
  return Boolean(info && info.firstRun === true && info.needsAutoConfigure === null && !hasApplied);
}

function firstRunApplyEnabled(info) {
  const summary = autoConfigPlainObject(info && info.autoConfigure);
  const errors = Array.isArray(summary.errors) ? summary.errors : [];
  return Boolean(
    info && info.firstRun === true && info.needsAutoConfigure === true
    && summary.existed !== true && errors.length === 0 && Object.keys(summary).length > 0,
  );
}

function stopFirstRunPolling() {
  if (state.firstrun.pollTimer !== null) {
    window.clearTimeout(state.firstrun.pollTimer);
    state.firstrun.pollTimer = null;
  }
}

// 检测 pending 时前端自动重试（最多 FIRST_RUN_POLL_LIMIT 次）；期间弹窗保持加载态。
function scheduleFirstRunPoll() {
  if (state.firstrun.pollTimer !== null) return;
  if (state.firstrun.pollCount >= FIRST_RUN_POLL_LIMIT) return;
  state.firstrun.pollTimer = window.setTimeout(async () => {
    state.firstrun.pollTimer = null;
    state.firstrun.pollCount += 1;
    if (!state.firstrun.modal || !state.firstrun.modalOpen) return;
    await loadFirstRunInfo();
    if (!state.firstrun.modal || !state.firstrun.modalOpen) return;
    if (firstRunPending(state.firstrun.info) && state.firstrun.pollCount < FIRST_RUN_POLL_LIMIT) {
      scheduleFirstRunPoll();
      return;
    }
    state.firstrun.pollCount = 0;
    renderFirstRunWelcome();
  }, FIRST_RUN_POLL_INTERVAL_MS);
}

function closeFirstRunModal() {
  stopFirstRunPolling();
  const modal = state.firstrun.modal;
  state.firstrun.modal = null;
  state.firstrun.modalOpen = false;
  if (modal) modal.close();
}

function goToManualConfigTutorial() {
  const target = '#/setup/config';
  if (String(location.hash || '') === target && session.currentRoute && session.currentRoute.name === 'setup') {
    selectSetupStep('config', { scroll: true });
    return;
  }
  location.hash = target;
}

function buildFirstRunBody(info) {
  const body = h('div', { class: 'firstrun-body' });
  const summary = autoConfigPlainObject(info && info.autoConfigure);
  const applied = autoConfigPlainObject(state.firstrun.applied);
  if (Object.keys(applied).length > 0) {
    body.appendChild(buildAutoConfigApplied(applied, applied));
    body.appendChild(h('p', { class: 'auto-config-hint' }, icon('info', 13),
      h('span', {}, '客户端连接配置已指向检测到的 dataDir 与管理令牌路径；若「设置 → 客户端配置」仍显示旧值，刷新页面即可。')));
    return body;
  }
  if (state.firstrun.error) {
    const errorInfo = describeError(state.firstrun.error);
    body.appendChild(h('div', { class: 'notice warn' }, icon('alert', 15),
      h('span', {}, `首次启动接口不可用：${errorInfo.title}${errorInfo.code ? `（${errorInfo.code}）` : ''}。可以先继续使用应用，或按手工教程完成配置；不会静默写入任何文件。`)));
    body.appendChild(h('p', { class: 'auto-config-hint' }, icon('terminal', 13),
      h('span', {}, '自动配置失败不影响手动配置；第 06 步「自动配置插件」卡片与完整手工教程仍然可用。')));
    return body;
  }
  if (!info || Object.keys(info).length === 0) {
    body.appendChild(h('div', { class: 'auto-config-loading' }, h('span', { class: 'spinner' }), '正在读取首次启动状态…'));
    return body;
  }
  if (info.firstRun !== true) {
    body.appendChild(h('div', { class: 'notice' }, icon('check', 15),
      h('span', {}, '首次配置已完成。如需重新写入插件配置，可到第 06 步「完整配置」使用自动配置卡片重新检测；检测与预览不会写文件。')));
    return body;
  }
  if (firstRunPending(info)) {
    body.appendChild(h('div', { class: 'auto-config-loading' }, h('span', { class: 'spinner' }),
      '正在后台检测本机 DSH profile 与 WeChatAgent（只读，不会写入任何文件）…'));
    body.appendChild(h('p', { class: 'auto-config-hint' }, icon('info', 13),
      h('span', {}, '检测最多约 5 秒；较慢时会先返回加载态，本弹窗会自动重试。你也可以先点「按教程手动配置」。')));
    return body;
  }
  if (Object.keys(summary).length === 0 || info.needsAutoConfigure !== true) {
    const reason = autoConfigText(info.reason) !== '—' ? String(info.reason) : '检测结果不完整';
    body.appendChild(h('div', { class: 'notice warn' }, icon('alert', 15),
      h('span', {}, `自动配置暂不可用：${reason}。可以继续使用应用，或按手工教程完成配置；不会静默写入任何文件。`)));
    body.appendChild(h('p', { class: 'auto-config-hint' }, icon('terminal', 13),
      h('span', {}, '第 06 步的完整手工教程始终保留，可随时回退。')));
    return body;
  }

  body.appendChild(h('p', { class: 'firstrun-lead' },
    '这台机器还没有完成首次配置。下面是只读检测结果，',
    h('strong', {}, '还没有写入任何文件'),
    '；点「一键自动配置（先备份）」后会先弹出二次确认，勾选确认后才备份并写入。'));
  body.appendChild(buildAutoConfigGrid(autoConfigFacts(summary)));
  if (Array.isArray(summary.changedFields) && summary.changedFields.length > 0) {
    body.appendChild(h('div', { class: 'auto-config-changed' },
      h('span', { class: 'auto-config-changed-label' }, '相对现有配置的变化'),
      summary.changedFields.map((field) => h('span', { class: 'auto-config-chip' }, autoConfigText(field))),
    ));
  }
  const warnNode = buildAutoConfigMessages(summary.warnings, 'warn', 'warnings · 警告（不中断流程，但需要你确认）');
  const errorNode = buildAutoConfigMessages(summary.errors, 'danger', 'errors · 错误（存在阻断性问题，修复前不能写入）');
  if (warnNode) body.appendChild(warnNode);
  if (errorNode) body.appendChild(errorNode);
  const blockNode = buildAutoConfigBlock(summary);
  if (blockNode) body.appendChild(blockNode);
  body.appendChild(h('div', { class: 'modal-warning' }, icon('alert', 14),
    h('span', {}, '写入只替换该 profile 里 dsh-moments-agent 的整条配置，其他插件条目、注释与 !!js 不动；写前自动备份，写入后必须重启 DSH 才生效。不会写入 Reader/Hook 令牌正文。')));
  return body;
}

function renderFirstRunWelcome() {
  stopFirstRunPolling();
  const previous = state.firstrun.modal;
  state.firstrun.modal = null;
  state.firstrun.modalOpen = false;
  if (previous) previous.close();

  const info = state.firstrun.info;
  const applied = Object.keys(autoConfigPlainObject(state.firstrun.applied)).length > 0;
  const pending = firstRunPending(info);
  const completed = Boolean(info && info.firstRun !== true);
  const applyEnabled = firstRunApplyEnabled(info);
  const actions = [];
  if (applied) {
    actions.push({ label: '查看手工教程', class: 'btn btn-outline', iconName: 'terminal', onClick: goToManualConfigTutorial });
    actions.push({ label: '关闭', class: 'btn btn-primary', iconName: 'check' });
  } else if (completed) {
    actions.push({ label: '前往第 06 步', class: 'btn btn-outline', iconName: 'terminal', onClick: goToManualConfigTutorial });
    actions.push({ label: '关闭', class: 'btn btn-primary' });
  } else {
    actions.push({ label: '保留现有设置并完成', class: 'btn btn-outline', iconName: 'check', onClick: async () => {
      try {
        state.setup.data = normalizeSetupData(await api.saveSetupState({ completed: true }));
        state.firstrun.info = { ...state.firstrun.info, firstRun: false, setupCompleted: true };
        rememberFirstRunDismiss();
        toast('首次配置已记录', '保留原有连接、发表模式与调度设置；可在概览中检查环境。', 'success');
      } catch (error) { setupPersistErrorToast(error); return false; }
    } });
    actions.push({
      label: '稍后',
      class: 'btn btn-ghost',
      onClick: () => {
        rememberFirstRunDismiss();
        toast('可以先跳过', '下次启动不会再自动弹出；可随时在「首次配置」页重新打开自动配置引导。', 'info', { duration: 5000 });
      },
    });
    actions.push({ label: '按教程手动配置', class: 'btn btn-outline', iconName: 'terminal', onClick: goToManualConfigTutorial });
    if (pending) {
      actions.push({
        label: '重新检测',
        class: 'btn btn-outline',
        iconName: 'refresh',
        onClick: () => {
          state.firstrun.pollCount = 0;
          loadFirstRunInfo({ refresh: true }).then(() => {
            if (state.firstrun.modalOpen) renderFirstRunWelcome();
          });
          return false; // 保持弹窗，检测完成后原地替换
        },
      });
    } else {
      actions.push({
        label: '一键自动配置（先备份）',
        class: 'btn btn-primary',
        iconName: 'shield',
        disabled: !applyEnabled,
        title: applyEnabled
          ? '先弹出二次确认；确认后才备份并写入，绝不静默写文件'
          : '已有插件配置或检测条件不满足；保留现有设置，可按教程手工检查',
        onClick: () => {
          closeFirstRunModal();
          openFirstRunApplyConfirm();
          return false;
        },
      });
    }
  }

  const modal = openModal({
    title: applied ? '自动配置已完成' : completed ? '本机自动配置' : '欢迎使用 DSH Moments Agent',
    subtitle: applied ? '配置已写入；重启 DSH 后生效' : '首次启动 · 只读检测，写入前必须二次确认',
    iconName: applied ? 'check' : 'sparkles',
    tone: applied ? undefined : 'warn',
    content: [buildFirstRunBody(info)],
    actions,
    cancelText: false,
    confirmText: false,
    footerNote: applied ? '不会自动重启 DSH' : '检测与预览不会写文件',
    onClose: () => {
      state.firstrun.modalOpen = false;
      state.firstrun.modal = null;
      stopFirstRunPolling();
    },
  });
  state.firstrun.modal = modal;
  state.firstrun.modalOpen = Boolean(modal);
  if (pending && modal) scheduleFirstRunPoll();
}

function maybeOpenFirstRunWelcome() {
  const info = state.firstrun.info;
  if (!info || info.firstRun !== true) return false;
  if (firstRunWelcomeDismissed() || state.firstrun.dismissedThisSession) return false;
  if (state.firstrun.autoOpened) return false;
  if (session.currentRoute && session.currentRoute.name !== 'dashboard') return false;
  state.firstrun.autoOpened = true;
  renderFirstRunWelcome();
  return true;
}

async function openFirstRunWelcomeManual() {
  state.firstrun.dismissedThisSession = false;
  const needsRefresh = !state.firstrun.info || Boolean(state.firstrun.error);
  await loadFirstRunInfo({ refresh: needsRefresh });
  renderFirstRunWelcome();
}

function openFirstRunApplyConfirm() {
  const info = state.firstrun.info || {};
  const summary = autoConfigPlainObject(info.autoConfigure);
  if (!firstRunApplyEnabled(info)) {
    toast('自动配置不可用', '没有可写入的检测结果，未执行任何写入；请按教程手动配置。', 'warn');
    return;
  }
  confirmAutoConfigureApply({
    summary,
    profileName: '',
    // 取消/关闭二次确认时回到欢迎引导，不静默写入任何文件。
    onCancel: () => renderFirstRunWelcome(),
    onApplied: async (result) => {
      state.firstrun.applied = autoConfigPlainObject(result);
      state.firstrun.pollCount = 0;
      try {
        state.setup.data = normalizeSetupData(await api.saveSetupState({ completed: true }));
        state.firstrun.info = { ...state.firstrun.info, firstRun: false, setupCompleted: true };
        rememberFirstRunDismiss();
      } catch (error) {
        setupPersistErrorToast(error);
      }
      const backup = autoConfigText(state.firstrun.applied.backupPath) !== '—'
        ? `备份：${state.firstrun.applied.backupPath}` : '请到 profile 目录核对 .bak 备份。';
      toast('配置已写入', `${backup}；请重启 DSH 后生效。`, 'success', { duration: 9000 });
      renderFirstRunWelcome();
    },
  });
}

export { loadFirstRunInfo, maybeOpenFirstRunWelcome, openFirstRunWelcomeManual };
