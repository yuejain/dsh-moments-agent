import { badge, h, icon } from "./dom.js";
import { openModal } from "./modal.js";
import { chatMemoryKindText, chatMemoryStatusBadge, splitChatTags } from "./chat-memory.js";
import { ApiError, api } from "./api.js";
import { toast } from "./feedback.js";
import { fmtRelative } from "./format.js";

function conversationRenderer({ reload, isEnabled, dash }) {
  const openMemberEditor = (member) => {
    const aliasInput = h('input', { class: 'input', type: 'text', value: member.alias || '', maxLength: 8, 'aria-label': '成员别名' });
    const summaryInput = h('textarea', { class: 'textarea', rows: 4, maxLength: 300, 'aria-label': '人物摘要' });
    summaryInput.value = member.summary || '';
    const traitsInput = h('input', { class: 'input', type: 'text', value: (Array.isArray(member.traits) ? member.traits : []).join('、'), placeholder: '例如：爱玩梗、表达直接', 'aria-label': '人物标签' });
    const topicsInput = h('input', { class: 'input', type: 'text', value: (Array.isArray(member.topics) ? member.topics : []).join('、'), placeholder: '例如：周末计划、美食', 'aria-label': '关注话题' });
    const styleInput = h('input', { class: 'input', type: 'text', value: member.style || '', maxLength: 120, 'aria-label': '说话风格' });
    const field = (label, control, help) => h('label', { class: 'field' },
      h('span', { class: 'field-label' }, label),
      control,
      help ? h('span', { class: 'field-help' }, help) : null,
    );
    openModal({
      title: `编辑人物印象：${member.alias || '未命名'}`,
      subtitle: '修正只保存在本机；真实昵称不会写入提示词或朋友圈。',
      iconName: 'user',
      content: [
        field('别名', aliasInput, '1~8 个中文 / 字母 / 数字 / 下划线；创作上下文只使用别名。'),
        field('摘要', summaryInput, '必填，1~300 字；请勿填写健康、收入等敏感推断。'),
        field('标签', traitsInput, '受控互动标签，用顿号或逗号分隔，最多 6 个（每个 ≤12 字）。'),
        field('关注话题', topicsInput, '用顿号或逗号分隔，最多 8 个（每个 ≤16 字）。'),
        field('说话风格', styleInput, '最多 120 字，例如「短句、语气轻松」。'),
      ],
      confirmText: '保存印象',
      onConfirm: () => {
        const alias = aliasInput.value.trim();
        const summary = summaryInput.value.trim();
        const style = styleInput.value.trim();
        const traits = splitChatTags(traitsInput.value);
        const topics = splitChatTags(topicsInput.value);
        if (alias && !/^[\u4e00-\u9fa5A-Za-z0-9_]{1,8}$/.test(alias)) {
          throw new ApiError('INVALID_INPUT', '别名只能是 1~8 个中文 / 字母 / 数字 / 下划线。', { kind: 'business' });
        }
        if (!summary) {
          throw new ApiError('INVALID_INPUT', '摘要必须是非空字符串（最多 300 字）；如需移除该人物印象请使用「删除」。', { kind: 'business' });
        }
        if (summary.length > 300) throw new ApiError('INVALID_INPUT', '摘要最多 300 字。', { kind: 'business' });
        if (traits.length > 6 || traits.some((item) => item.length > 12)) {
          throw new ApiError('INVALID_INPUT', '标签最多 6 个，每个不超过 12 字。', { kind: 'business' });
        }
        if (topics.length > 8 || topics.some((item) => item.length > 16)) {
          throw new ApiError('INVALID_INPUT', '话题最多 8 个，每个不超过 16 字。', { kind: 'business' });
        }
        if (style.length > 120) throw new ApiError('INVALID_INPUT', '说话风格最多 120 字。', { kind: 'business' });
        const payload = { summary, style, traits, topics };
        if (alias) payload.alias = alias;
        return api.updateChatMember(member.impressionId, payload);
      },
      after: () => {
        toast('人物印象已保存', '后续创作会使用修正后的印象；本次修正只保存在本机。', 'success');
        reload();
      },
    });
  };

  const buildMember = (member) => {
    const traits = Array.isArray(member.traits) ? member.traits : [];
    const topics = Array.isArray(member.topics) ? member.topics : [];
    const canEdit = isEnabled();
    const editBtn = h('button', {
      class: 'btn btn-outline btn-sm',
      type: 'button',
      disabled: !canEdit,
      title: canEdit ? '修正别名 / 摘要 / 标签 / 话题 / 风格' : '开启社交记忆后才能修正印象',
    }, '编辑印象');
    editBtn.addEventListener('click', () => openMemberEditor(member));
    const deleteBtn = h('button', { class: 'btn btn-ghost btn-sm chat-danger-btn', type: 'button' }, icon('x', 13), '删除');
    deleteBtn.addEventListener('click', () => openModal({
      title: `删除人物印象「${member.alias || '未命名'}」？`,
      subtitle: '只删除本机保存的印象，不修改微信聊天记录；下次同步可能重新生成。',
      iconName: 'alert',
      danger: true,
      confirmText: '确认删除',
      content: [h('p', {}, '删除后不会再作为创作参考；该会话内其他成员印象不受影响。')],
      onConfirm: () => api.deleteChatMember(member.impressionId),
      after: () => {
        toast('人物印象已删除', '只影响本机记忆数据。', 'success');
        reload();
      },
    }));
    return h('div', { class: 'chat-member' },
      h('div', { class: 'chat-member-head' },
        h('strong', { class: 'chat-member-alias' }, member.alias || '未命名'),
        chatMemoryStatusBadge(member.status),
        member.displayName ? h('span', { class: 'chat-member-real' }, `本机昵称：${member.displayName}`) : null,
      ),
      h('p', { class: `chat-member-summary${member.summary ? '' : ' empty'}` }, member.summary || '暂无摘要'),
      traits.length || topics.length
        ? h('div', { class: 'chat-tags' },
          ...traits.map((text) => h('span', { class: 'chat-tag trait' }, text)),
          ...topics.map((text) => h('span', { class: 'chat-tag topic' }, `#${text}`)),
        )
        : null,
      h('div', { class: 'chat-member-meta' },
        h('span', {}, `证据 ${Number(member.evidenceCount) || 0} 条`),
        member.confidence !== null && member.confidence !== undefined
          ? h('span', {}, `置信度 ${Math.round(Number(member.confidence) * 100)}%`)
          : null,
        h('span', {}, `更新于 ${fmtRelative(member.updatedAt)}`),
      ),
      h('div', { class: 'chat-member-actions' }, editBtn, deleteBtn),
    );
  };

  const buildConversation = (item) => {
    const conversation = (item && item.conversation) || {};
    const members = Array.isArray(item && item.members) ? item.members : [];
    const label = conversation.label || '未命名会话';
    const purgeBtn = h('button', { class: 'btn btn-ghost btn-sm chat-danger-btn', type: 'button' }, icon('x', 13), '清除该会话');
    purgeBtn.addEventListener('click', () => openModal({
      title: `清除会话「${label}」？`,
      subtitle: '会删除本机保存的该会话消息与全部人物印象；不可撤销。',
      iconName: 'alert',
      danger: true,
      confirmText: '确认清除',
      content: [
        h('p', {}, `该会话当前有 ${members.length} 个人物印象。清除后需要重新同步才会再次生成；微信聊天记录不会被删除或修改。`),
        conversation.displayName ? h('p', { class: 'field-help' }, `本机名称：${conversation.displayName}`) : null,
      ],
      footerNote: '不会删除或修改微信聊天记录',
      onConfirm: () => api.purgeChatConversation(conversation.conversationKey),
      after: (result) => {
        toast(
          '会话已清除',
          `删除消息 ${dash(result && result.messages)} 条、人物印象 ${dash(result && result.members)} 个。`,
          'success',
        );
        reload();
      },
    }));
    const memberGrid = h('div', { class: 'chat-member-grid' });
    if (members.length === 0) memberGrid.append(h('p', { class: 'field-help' }, '暂无人物印象。同步产生足够证据后会自动生成，也可稍后手动修正。'));
    for (const member of members) memberGrid.append(buildMember(member));
    return h('div', { class: 'chat-conversation' },
      h('div', { class: 'chat-conversation-top' },
        h('div', {},
          h('div', { class: 'chat-conversation-title' },
            h('strong', {}, label),
            badge(chatMemoryKindText(conversation.kind), conversation.kind === 'private' ? 'info' : 'muted', false),
            conversation.enabled === false ? badge('未参与同步', 'warn', false) : null,
          ),
          h('div', { class: 'chat-conversation-meta' },
            h('span', {}, `成员 ${members.length}`),
            h('span', {}, `最后消息 ${conversation.lastMessageAt ? fmtRelative(conversation.lastMessageAt) : '—'}`),
            h('span', {}, `上次同步 ${conversation.lastSyncedAt ? fmtRelative(conversation.lastSyncedAt) : '尚未同步'}`),
            conversation.displayName ? h('span', {}, `本机名称 ${conversation.displayName}`) : null,
          ),
        ),
        conversation.conversationKey ? purgeBtn : null,
      ),
      memberGrid,
    );
  };

  return buildConversation;
}

export { conversationRenderer };
