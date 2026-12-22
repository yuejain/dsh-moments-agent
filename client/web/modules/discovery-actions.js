import { autoConfigFacts, autoConfigModelText, autoConfigPlainObject, autoConfigStatusBadge, autoConfigText, autoConfigView, buildAutoConfigApplied, buildAutoConfigBlock, buildAutoConfigGrid, buildAutoConfigMessages } from "./discovery-summary.js";
import { badge, h, icon } from "./dom.js";
import { modalRow, modalSection, openModal } from "./modal.js";
import { api } from "./api.js";
import { describeError, toast } from "./feedback.js";

/** 自动配置写入的统一二次确认 Modal；首次启动引导与第 06 步卡片共用。 */
function confirmAutoConfigureApply({ summary, profileName = '', onApplied = null, onCancel = null }) {
  const detected = autoConfigPlainObject(summary.detected);
  const patchPath = autoConfigText(summary.patchPath) !== '—' ? String(summary.patchPath) : '检测结果中的 profile 配置文件';
  const content = [
    h('div', { class: 'modal-warning' }, icon('alert', 14),
      h('span', {}, '写入会替换该 profile 中 dsh-moments-agent 的整条配置；其他插件条目、注释与 !!js 不会被改动。写入前会自动备份原文件，但必须重启 DSH 后才生效。')),
    modalSection('写入摘要', h('div', { class: 'modal-rows' },
      modalRow('DSH profile', autoConfigText(summary.profile || profileName)),
      modalRow('配置文件', h('span', { class: 'mono' }, patchPath)),
      modalRow('插件条目', autoConfigText(summary.existed === true ? '已有条目 → 整块替换'
        : summary.existed === false ? '没有条目 → 追加到文件末尾' : null)),
      modalRow('数据目录', autoConfigText(detected.dataDir || detected.data_dir || summary.dataDir)),
      modalRow('模型', autoConfigText(autoConfigModelText(detected))),
    )),
    h('div', { class: 'modal-warning' }, icon('shield', 14),
      h('span', {}, '不会写入 Reader/Hook 令牌正文、密码或聊天内容，也不会修改 WeChatAgent 的任何配置或文件。写入成功后，客户端连接配置也会指向检测到的 dataDir 与 admin-token.txt。')),
    profileName && !summary.profile
      ? h('p', { class: 'field-help' }, `将按 profile「${profileName}」重新检测后写入。`)
      : null,
  ];
  openModal({
    title: '写入插件配置（先备份）？',
    subtitle: '写入后需要重启 DSH 或重载插件才会生效。',
    iconName: 'shield',
    tone: 'warn',
    content,
    confirmText: '备份并写入',
    confirmIcon: 'check',
    requireCheckText: '我已核对预览，确认写入该 profile 的 dsh-moments-agent 条目。',
    onConfirm: async () => {
      const payload = { apply: true };
      const profile = summary.profile || String(profileName || '').trim();
      if (profile) payload.profile = profile;
      return api.autoConfigure(payload);
    },
    after: (data) => {
      const result = autoConfigPlainObject(data);
      if (typeof onApplied === 'function') onApplied(result);
    },
    onCancel: typeof onCancel === 'function' ? onCancel : null,
  });
}

function openAutoConfigApplyModal(render) {
  const summary = autoConfigPlainObject(autoConfigView.summary);
  if (Object.keys(summary).length === 0) {
    toast('请先检测本机环境', '没有可写入的预览结果，未执行任何写入。', 'warn');
    return;
  }
  confirmAutoConfigureApply({
    summary,
    profileName: autoConfigView.profileName,
    onApplied: (result) => {
      autoConfigView.result = result;
      autoConfigView.summary = { ...autoConfigPlainObject(autoConfigView.summary), ...autoConfigView.result };
      autoConfigView.status = 'ready';
      render();
      const backup = autoConfigText(autoConfigView.result.backupPath) !== '—'
        ? `备份：${autoConfigView.result.backupPath}` : '请到 profile 目录核对 .bak 备份。';
      toast('配置已写入', `${backup}；重启 DSH 后生效。`, 'success', { duration: 9000 });
    },
  });
}

async function detectAutoConfig(render) {
  if (autoConfigView.status === 'loading') return;
  autoConfigView.status = 'loading';
  autoConfigView.error = null;
  autoConfigView.result = null;
  render();
  try {
    const profileName = String(autoConfigView.profileName || '').trim();
    // 默认 GET（只读检测）；指定 profile 时用 apply=false 重新检测，两者都绝不写文件。
    const data = profileName
      ? await api.autoConfigure({ profile: profileName, apply: false })
      : await api.autoConfigurePreview();
    autoConfigView.summary = autoConfigPlainObject(data);
    autoConfigView.status = 'ready';
    toast('检测完成（未写文件）', `profile：${autoConfigText(autoConfigView.summary.profile)}。请先核对预览，再决定是否写入。`, 'success', { duration: 6000 });
  } catch (error) {
    autoConfigView.status = 'error';
    autoConfigView.error = error;
    autoConfigView.summary = null;
    const info = describeError(error);
    toast('自动配置检测失败', `${info.title}：${info.detail}${info.code ? `（${info.code}）` : ''}`, 'error', { duration: 8000 });
  } finally {
    render();
  }
}

function buildAutoConfigError() {
  const info = describeError(autoConfigView.error);
  return h('div', { class: 'auto-config-error' },
    h('div', { class: 'auto-config-error-title' }, icon('alert', 14), info.title),
    h('p', { class: 'auto-config-error-msg' }, info.detail || '没有更多错误信息。'),
    info.code ? h('code', { class: 'auto-config-error-code' }, String(info.code)) : null,
    h('p', { class: 'auto-config-hint' }, icon('info', 13),
      h('span', {}, '自动配置依赖 DSH profile 与 WeChatAgent 探测；失败时不会写入任何文件，可以继续按下方手工教程完成配置。')),
  );
}

function buildAutoConfigCard() {
  const card = h('div', { class: 'auto-config-card' });
  const host = h('div', { class: 'auto-config-content' });
  card.appendChild(host);

  const render = () => {
    const view = autoConfigView;
    const summary = autoConfigPlainObject(view.summary);
    const hasSummary = Object.keys(summary).length > 0;
    const errors = Array.isArray(summary.errors) ? summary.errors.filter((item) => autoConfigText(item) !== '—') : [];
    const loading = view.status === 'loading';
    const applied = Object.keys(autoConfigPlainObject(view.result)).length > 0;

    const profileInput = h('input', {
      class: 'input auto-config-profile-input',
      type: 'text',
      placeholder: 'profile（留空自动检测）',
      value: view.profileName || '',
      autocomplete: 'off',
      spellcheck: 'false',
      'aria-label': 'DSH profile 名称（可选）',
    });
    profileInput.addEventListener('input', () => { autoConfigView.profileName = profileInput.value; });

    const detectBtn = h('button', {
      class: 'btn btn-outline btn-sm',
      type: 'button',
      disabled: loading,
      onclick: () => detectAutoConfig(render),
    }, loading ? h('span', { class: 'spinner' }) : icon('refresh', 14),
      loading ? '检测中…' : hasSummary ? '重新检测' : '检测本机环境');

    const writeBtn = h('button', {
      class: 'btn btn-primary btn-sm',
      type: 'button',
      disabled: loading || !hasSummary || errors.length > 0,
      title: !hasSummary ? '请先检测本机环境并核对预览'
        : errors.length > 0 ? '预览中存在未解决的问题，已禁止写入' : '二次确认后自动备份并写入',
      onclick: () => openAutoConfigApplyModal(render),
    }, icon('shield', 14), '写入配置（先备份）');

    const head = h('div', { class: 'auto-config-head' },
      h('div', { class: 'auto-config-head-main' },
        h('h4', { class: 'auto-config-title' }, icon('sparkles', 17), '自动配置插件（推荐）'),
        h('p', { class: 'auto-config-sub' }, '只读检测本机 DSH profile 与 WeChatAgent，生成并预览 cordis.patch.yml 的插件条目；写入前自动备份，只有二次确认后才会执行。'),
      ),
      h('div', { class: 'auto-config-actions' },
        h('label', { class: 'auto-config-profile' }, 'profile', profileInput),
        h('span', {}, autoConfigStatusBadge()),
        detectBtn,
        writeBtn,
      ),
    );

    const bodyChildren = [];
    if (loading) {
      bodyChildren.push(h('div', { class: 'auto-config-loading' }, h('span', { class: 'spinner' }), '正在检测本机环境（只读，不会写文件）…'));
    } else if (view.status === 'error') {
      bodyChildren.push(buildAutoConfigError());
    } else if (!hasSummary) {
      bodyChildren.push(h('p', { class: 'auto-config-hint' }, icon('info', 13),
        h('span', {}, '点击「检测本机环境」先预览将要写入的配置；检测和预览都不会修改任何文件。多 profile 环境可在左上角输入 profile 名称后重新检测。')));
    } else {
      if (applied) bodyChildren.push(buildAutoConfigApplied());
      bodyChildren.push(h('div', { class: 'auto-config-status-line' },
        badge(applied ? '已写入 · 待重启 DSH' : '只读预览 · 未写入', applied ? 'warn' : 'ok', false),
        h('span', { class: 'auto-config-muted' }, applied ? '写入成功后请重启 DSH，再继续第 07 步演练。' : '以下内容尚未写入任何文件；核对无误后再点击「写入配置（先备份）」。'),
      ));
      bodyChildren.push(buildAutoConfigGrid(autoConfigFacts(summary)));
      if (Array.isArray(summary.changedFields) && summary.changedFields.length > 0) {
        bodyChildren.push(h('div', { class: 'auto-config-changed' },
          h('span', { class: 'auto-config-changed-label' }, '相对现有配置的变化'),
          summary.changedFields.map((field) => h('span', { class: 'auto-config-chip' }, autoConfigText(field))),
        ));
      } else {
        bodyChildren.push(h('p', { class: 'auto-config-muted' }, '没有检测到相对现有配置的变化字段；写入仍会按本次生成的条目整块重建。'));
      }
      const warnNode = buildAutoConfigMessages(summary.warnings, 'warn', 'warnings · 警告（不中断流程，但需要你确认）');
      const errorNode = buildAutoConfigMessages(summary.errors, 'danger', 'errors · 错误（存在阻断性问题，修复前不能写入）');
      if (warnNode) bodyChildren.push(warnNode);
      if (errorNode) bodyChildren.push(errorNode);
      const blockNode = buildAutoConfigBlock(summary);
      if (blockNode) bodyChildren.push(blockNode);
      bodyChildren.push(h('p', { class: 'auto-config-hint' }, icon('shield', 13),
        h('span', {}, '预览与写入都不包含 Reader/Hook 令牌正文、密码或聊天内容；只修改选中的 profile，不碰其他插件条目。')));
    }
    if (hasSummary || view.status === 'error') {
      bodyChildren.push(h('p', { class: 'auto-config-hint' }, icon('terminal', 13),
        h('span', {}, '自动配置失败或字段缺失时，可继续使用下方手工教程完成配置；手工教程始终完整保留。')));
    }

    host.replaceChildren(head, h('div', { class: 'auto-config-body' }, bodyChildren));
  };

  render();
  return card;
}

export { buildAutoConfigCard, confirmAutoConfigureApply };
