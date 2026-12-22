import { badge, h, icon, setChildren } from "./dom.js";
import { buildErrorCard, describeError, toast } from "./feedback.js";
import { api } from "./api.js";
import { conversationRenderer } from "./chat-memory-members.js";
import { openModal } from "./modal.js";
import { policyTile } from "./control-settings.js";
import { fmtMinutes, fmtRelative } from "./format.js";

function chatMemoryStatusBadge(status) {
  const map = {
    new: ['待观察', 'muted'],
    observed: ['已观察', 'ok'],
    owner_edited: ['已修正', 'info'],
  };
  const [label, tone] = map[status] || ['未知', 'muted'];
  return badge(label, tone, false);
}

function chatMemoryKindText(kind) {
  return kind === 'private' ? '私聊' : '群聊';
}

function splitChatTags(value) {
  return String(value || '')
    .split(/[,，、]/)
    .map((item) => item.trim())
    .filter(Boolean);
}

/**
 * 设置页「社交记忆」卡片：总开关 / 私聊开关 / 统计 / 立即同步 / 会话与人物印象管理。
 * 默认关闭；只有所有者显式开启后才读取 WeChatAgent 白名单内的会话。
 * 所有写操作只影响本机记忆数据，不修改微信聊天记录，也不批准、准备或发表内容。
 */
function buildChatMemoryCard(chatMemoryResult) {
  const card = h('section', { class: 'card chat-memory-card', id: 'chat-memory-settings' });
  const body = h('div', { class: 'card-body' });
  card.append(
    h('div', { class: 'card-head' },
      h('div', {},
        h('h3', { class: 'card-title' }, icon('message'), '社交记忆'),
        h('p', { class: 'card-sub' }, '从白名单内的聊天提炼人物印象，作为创作的弱参考；默认关闭，只在本机可见。'),
      ),
    ),
    body,
  );

  let view = chatMemoryResult && chatMemoryResult.status === 'fulfilled' ? (chatMemoryResult.value || {}) : null;
  let loadError = chatMemoryResult && chatMemoryResult.status === 'rejected' ? chatMemoryResult.reason : null;
  let lastSync = null;
  let busy = false;

  const settingsOf = () => (view && view.settings) || {};
  const isEnabled = () => Boolean(settingsOf().enabled ?? (view && view.enabled));
  const dash = (value) => (value === null || value === undefined || value === '' ? '—' : value);
  const readError = (error) => describeError(error).detail || String(error);

  const reload = async () => {
    try {
      view = await api.chatMemory();
      loadError = null;
    } catch (error) {
      loadError = error;
    }
    render();
  };

  /** 保存设置并读回核对；不匹配时抛错，不报告保存成功。 */
  const persistSettings = async (patch) => {
    await api.saveChatMemorySettings(patch);
    const fresh = await api.chatMemory();
    const saved = (fresh && fresh.settings) || {};
    const mismatched = Object.entries(patch).some(([key, value]) => JSON.stringify(saved[key]) !== JSON.stringify(value));
    if (mismatched) throw new Error('保存后的读回值不一致，请重新读取核对；未报告保存成功。');
    view = fresh;
    loadError = null;
    return saved;
  };

  const saveSettings = async (patch, successTitle, successText) => {
    await persistSettings(patch);
    toast(successTitle, successText || '', 'success');
    render();
  };

  const syncNow = async (button) => {
    if (busy) return;
    busy = true;
    button.disabled = true;
    setChildren(button, h('span', { class: 'spinner' }), '同步中…');
    try {
      lastSync = (await api.syncChatMemory()) || {};
      const skipped = Array.isArray(lastSync.skipped) ? lastSync.skipped : [];
      const errors = Array.isArray(lastSync.errors) ? lastSync.errors : [];
      toast(
        '社交记忆已同步',
        `会话 ${dash(lastSync.conversations)} 个 · 新消息 ${dash(lastSync.newMessages)} 条 · 印象更新 ${dash(lastSync.impressionsUpdated)} 条${skipped.length ? ` · 跳过 ${skipped.length} 个` : ''}`,
        skipped.length || errors.length ? 'warn' : 'success',
        { duration: 7000 },
      );
    } catch (error) {
      const info = describeError(error);
      lastSync = { error: info };
      toast('同步失败', `${info.detail}${info.code ? `（${info.code}）` : ''}`, 'error', { duration: 7000 });
    } finally {
      busy = false;
    }
    await reload();
  };

  const buildConversation = conversationRenderer({ reload, isEnabled, dash });
  const render = () => {
    body.replaceChildren();
    if (loadError) {
      body.append(
        h('p', { class: 'field-help' }, '当前插件没有提供社交记忆管理接口；请更新并重载新版 DSH 插件后重试。'),
        buildErrorCard(loadError, { onRetry: () => reload(), retryLabel: '重新读取社交记忆' }),
      );
      return;
    }
    const currentSettings = settingsOf();
    const stats = (view && view.stats) || {};
    const conversations = view && Array.isArray(view.conversations) ? view.conversations : [];
    const enabled = isEnabled();

    const masterInput = h('input', { type: 'checkbox', checked: enabled, 'aria-label': '启用社交记忆' });
    masterInput.addEventListener('change', () => {
      const next = Boolean(masterInput.checked);
      masterInput.checked = !next;
      if (next) {
        openModal({
          title: '开启社交记忆？',
          subtitle: '开启后才会读取插件白名单内的群聊；私聊需要单独开启。',
          iconName: 'message',
          content: [
            h('p', {}, '插件会按同步间隔读取 WeChatAgent 白名单内会话的近期纯文本消息，并在本机生成人物印象；关闭时不会读取任何聊天。'),
            h('p', {}, '聊天原文与真实昵称不会进入模型提示词或朋友圈；人物印象可在本卡片编辑或删除。'),
          ],
          confirmText: '确认开启',
          onConfirm: () => persistSettings({ enabled: true }),
          after: () => {
            toast('社交记忆已开启', '可点击「立即同步」读取白名单内的会话。', 'success');
            render();
          },
        });
        return;
      }
      saveSettings({ enabled: false }, '社交记忆已关闭', '已停止读取新的聊天；本机已保存的印象仍可查看或删除。')
        .catch((error) => { render(); toast('关闭失败', readError(error), 'error'); });
    });

    const privateInput = h('input', {
      type: 'checkbox',
      checked: Boolean(currentSettings.includePrivate),
      disabled: !enabled,
      'aria-label': '包含私聊',
    });
    privateInput.addEventListener('change', () => {
      if (!enabled) return;
      const next = Boolean(privateInput.checked);
      privateInput.checked = !next;
      if (!next) {
        saveSettings({ includePrivate: false }, '已停止读取私聊', '群聊同步不受影响。')
          .catch((error) => { render(); toast('保存失败', readError(error), 'error'); });
        return;
      }
      openModal({
        title: '允许读取私聊？',
        subtitle: '私聊内容更敏感：开启后白名单内的一对一会话也会被同步。',
        iconName: 'lock',
        tone: 'warn',
        content: [h('p', {}, '只读取 WeChatAgent 白名单内、已获上游授权的私聊纯文本；不会读取图片、语音、文件或链接卡片。')],
        confirmText: '确认开启私聊',
        onConfirm: () => persistSettings({ includePrivate: true }),
        after: () => {
          toast('已允许读取私聊', '下一次同步会包含白名单内的私聊会话。', 'success');
          render();
        },
      });
    });

    const syncBtn = h('button', {
      class: 'btn btn-outline btn-sm',
      type: 'button',
      disabled: !enabled,
      title: enabled ? '立即从 WeChatAgent 同步白名单内会话' : '请先开启社交记忆',
    }, icon('refresh'), enabled ? '立即同步' : '开启后可同步');
    syncBtn.addEventListener('click', () => syncNow(syncBtn));

    body.append(h('div', { class: 'chat-memory-toolbar' },
      h('div', { class: 'chat-memory-switches' },
        h('label', { class: 'chat-memory-switch' }, masterInput, h('span', {}, '启用社交记忆')),
        h('label', { class: `chat-memory-switch${enabled ? '' : ' is-disabled'}`, title: enabled ? null : '请先开启社交记忆' },
          privateInput, h('span', {}, '包含私聊'), h('span', { class: 'chat-memory-hint' }, '私聊需单独开启')),
      ),
      syncBtn,
    ));

    body.append(enabled
      ? h('div', { class: 'notice' }, icon('shield', 15),
        h('span', {}, '已开启：只读取 WeChatAgent 白名单内的会话；聊天原文与真实昵称不会进入提示词或朋友圈。人物印象仅保存在本机，可随时编辑或删除。'))
      : h('div', { class: 'notice warn' }, icon('lock', 15),
        h('span', {}, '社交记忆默认关闭。只有在插件配置（chatMemory.enabled）或本卡片中显式开启后，才会读取插件白名单内的群聊消息；私聊需要单独开启「包含私聊」。关闭时不会读取微信聊天；已保存的会话仍可查看，可清除会话或删除印象（修正印象需先开启）。')));

    body.append(h('div', { class: 'policy-grid chat-memory-stats' },
      policyTile('会话', dash(stats.conversations ?? conversations.length)),
      policyTile('消息', dash(stats.messages)),
      policyTile('人物印象', dash(stats.members)),
      policyTile('上次同步', stats.lastSyncedAt ? fmtRelative(stats.lastSyncedAt) : '尚未同步'),
    ));

    const whitelist = Array.isArray(currentSettings.conversations) ? currentSettings.conversations : [];
    body.append(h('p', { class: 'field-help' },
      `自动同步间隔 ${fmtMinutes(currentSettings.syncIntervalMinutes)} · 每会话最多 ${dash(currentSettings.maxMessagesPerConversation)} 条消息 · 消息保留 ${dash(currentSettings.retentionDays)} 天 · 印象有效期 ${dash(currentSettings.impressionTtlDays)} 天 · 每会话最多 ${dash(currentSettings.maxMembersPerConversation)} 位成员 · 白名单：${whitelist.length ? whitelist.join('、') : '上游白名单内全部'} · 提示词匿名化：始终开启`));

    if (lastSync) {
      if (lastSync.error) {
        body.append(h('div', { class: 'notice danger' }, icon('alert', 15),
          h('span', {}, `上次同步失败：${lastSync.error.detail || '未知错误'}${lastSync.error.code ? `（${lastSync.error.code}）` : ''}`)));
      } else {
        const skipped = Array.isArray(lastSync.skipped) ? lastSync.skipped : [];
        const errors = Array.isArray(lastSync.errors) ? lastSync.errors : [];
        body.append(h('div', { class: `notice${skipped.length || errors.length ? ' warn' : ''}` },
          icon(skipped.length || errors.length ? 'alert' : 'check', 15),
          h('div', {},
            h('strong', {}, '上次同步结果'),
            h('p', {}, `会话 ${dash(lastSync.conversations)} 个 · 新消息 ${dash(lastSync.newMessages)} 条 · 印象更新 ${dash(lastSync.impressionsUpdated)} 条 · 跳过 ${skipped.length} 个会话`),
            skipped.length
              ? h('ul', { class: 'chat-skip-list' },
                ...skipped.map((entry) => h('li', {},
                  h('span', { class: 'chat-skip-label' }, (entry && entry.label) || '未知会话'),
                  '：',
                  (entry && entry.reason) || '未说明原因',
                )))
              : null,
            errors.length
              ? h('ul', { class: 'chat-skip-list' },
                ...errors.map((entry) => h('li', {}, `错误：${typeof entry === 'string' ? entry : JSON.stringify(entry)}`)))
              : null,
          )));
      }
    }

    const list = h('div', { class: 'chat-memory-list' });
    if (conversations.length === 0) {
      list.append(h('p', { class: 'field-help' }, enabled
        ? '暂无会话数据：点击「立即同步」读取白名单内的群聊。'
        : '开启社交记忆并同步后，这里会显示白名单内的会话与人物印象。'));
    }
    for (const item of conversations) list.append(buildConversation(item));
    body.append(
      h('div', { class: 'chat-memory-section-head' },
        h('strong', {}, '会话与人物印象'),
        h('span', { class: 'field-help' }, '真实昵称只在本机展示；可编辑别名、摘要、标签，或删除单条印象'),
      ),
      list,
      h('p', { class: 'field-help' }, '所有操作只影响本机保存的社交记忆，不会修改或删除微信聊天记录，也不会批准、准备或发表朋友圈。'),
    );
  };

  render();
  return card;
}

export { buildChatMemoryCard, chatMemoryKindText, chatMemoryStatusBadge, splitChatTags };
