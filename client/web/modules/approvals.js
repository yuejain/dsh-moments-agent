import { $, approvalStatusBadge, badge, emptyState, h, hashBlock, icon, pageSkeleton, shortHash, shortId } from "./dom.js";
import { buildFailureNotice, loadCore } from "./snapshot.js";
import { session, state } from "./state.js";
import { buildErrorCard, isConnError, toast } from "./feedback.js";
import { refreshCurrent, routeParam } from "./router.js";
import { approvalById, channelText, countdownNode, fmtDateTime, fmtRelative, taskById, textSnippet, visibilityText } from "./format.js";
import { api } from "./api.js";
import { APPROVAL_STATUS_ZH } from "./labels.js";
import { modalRow, modalSection, openModal } from "./modal.js";

let approvalsUI = null;

async function renderApprovals(token) {
  const page = $('#page');
  const hadContent = page.childElementCount > 0;
  if (!hadContent) page.appendChild(pageSkeleton());
  const { errors, failed, allFailed } = await loadCore();
  if (token !== session.renderSeq) return;
  if (allFailed) {
    page.replaceChildren(h('div', { class: 'page' }, buildErrorCard(errors[0], { onRetry: () => refreshCurrent(true), retryLabel: '重新连接' })));
    return;
  }
  const routeApprovalId = routeParam(state.route, 0);
  const approvals = [...state.approvals].sort((a, b) => new Date(b.createdAt || 0) - new Date(a.createdAt || 0));
  if (routeApprovalId && approvalById(routeApprovalId) && state.approvalSel !== routeApprovalId) {
    state.approvalSel = routeApprovalId;
  }
  if (!state.approvalSel || !approvalById(state.approvalSel)) {
    state.approvalSel = approvals.length > 0 ? approvals[0].approvalId : null;
  }

  const root = h('div', { class: 'page' });
  if (errors.length > 0) {
    const notice = buildFailureNotice(errors);
    if (notice) root.appendChild(notice);
  }
  root.appendChild(h('div', { class: 'toolbar' },
    h('div', { class: 'chips' },
      badge(`${approvals.length} 条待审批`, approvals.length ? 'warn' : 'ok'),
      h('span', { class: 'toolbar-hint' }, '批准会把当前正文、图片、可见范围与目标账号一起锁定；任何改写都会让审批失效。'),
    ),
    h('span', { class: 'toolbar-hint' }, '每 15 秒自动刷新 · 页面隐藏时暂停'),
  ));

  const layout = h('div', { class: 'approvals-layout' });
  const listCard = h('section', { class: 'card' });
  listCard.appendChild(h('div', { class: 'card-head' },
    h('div', {}, h('h3', { class: 'card-title' }, icon('inbox'), '审批队列'), h('p', { class: 'card-sub' }, '按创建时间倒序')),
    approvals.length ? h('button', { class: 'btn btn-ghost btn-sm', type: 'button', onclick: () => refreshCurrent(true) }, icon('refresh', 14), '刷新') : null,
  ));
  const listHost = h('div', { class: 'approval-list' });
  if (failed.approvals && approvals.length === 0) {
    listHost.appendChild(buildErrorCard(errors.find((item) => isConnError(item)) || errors[0], { onRetry: () => refreshCurrent(true) }));
  } else if (approvals.length === 0) {
    listHost.appendChild(emptyState({
      iconName: 'shield',
      title: '没有待审批内容',
      text: '新草稿通过审核后会自动出现在这里；也可以去创作页生成一条新的候选内容。',
      action: h('a', { class: 'btn btn-primary btn-sm', href: '#/compose' }, icon('spark', 14), '去创作'),
    }));
  } else {
    for (const approval of approvals) listHost.appendChild(buildApprovalListItem(approval));
  }
  listCard.appendChild(listHost);
  layout.appendChild(listCard);

  const detailHost = h('div', { id: 'approval-detail' });
  layout.appendChild(detailHost);
  root.appendChild(layout);
  page.replaceChildren(root);

  approvalsUI = { detailHost, approvals };
  const selected = state.approvalSel ? approvalById(state.approvalSel) : null;
  if (selected) await renderApprovalDetail(detailHost, selected);
  else detailHost.appendChild(h('section', { class: 'card' }, h('div', { class: 'card-body' }, emptyState({ iconName: 'inbox', title: '选择一条审批', text: '左侧列表会展示待审批的正文摘要、哈希前缀与过期倒计时。' }))));
}

function buildApprovalListItem(approval) {
  const summary = taskById(approval.taskId);
  const text = (summary && summary.draft && summary.draft.text) || '';
  const selected = state.approvalSel === approval.approvalId;
  const item = h('button', {
    class: `approval-item${selected ? ' selected' : ''}`,
    type: 'button',
    'aria-pressed': selected ? 'true' : 'false',
  },
    h('div', { class: 'approval-item-top' },
      approvalStatusBadge(approval.status),
      h('span', { class: 'approval-item-id', title: approval.approvalId }, shortId(approval.approvalId, 16)),
    ),
    h('p', { class: 'approval-snippet' }, textSnippet(text, 76) || '（没有可读取的正文摘要）'),
    h('div', { class: 'approval-item-meta' },
      h('span', { class: 'mono', title: approval.contentHash }, `哈希 ${shortHash(approval.contentHash, 16)}`),
      countdownNode(approval.expiresAt),
    ),
  );
  item.addEventListener('click', () => selectApproval(approval.approvalId));
  return item;
}

function selectApproval(approvalId) {
  if (!approvalsUI) return;
  state.approvalSel = approvalId;
  const approval = approvalById(approvalId);
  document.querySelectorAll('.approval-item').forEach((node) => {
    const idNode = node.querySelector('.approval-item-id');
    const isSelected = Boolean(idNode && idNode.getAttribute('title') === approvalId);
    node.classList.toggle('selected', isSelected);
    node.setAttribute('aria-pressed', isSelected ? 'true' : 'false');
  });
  try { history.replaceState(null, '', `#/approvals/${encodeURIComponent(approvalId)}`); } catch { /* 忽略 */ }
  approvalsUI.detailHost.replaceChildren(h('section', { class: 'card' }, h('div', { class: 'card-body' }, h('div', { class: 'skeleton sk-line w40 lg' }), h('div', { class: 'skeleton sk-block' }))));
  if (approval) renderApprovalDetail(approvalsUI.detailHost, approval);
}

async function renderApprovalDetail(host, approval) {
  const requestedId = approval.approvalId;
  let preview = null;
  let previewError = null;
  try {
    preview = await api.preview(approval.taskId);
  } catch (error) {
    previewError = error;
  }
  if (state.approvalSel !== requestedId || !host.isConnected) return;
  host.replaceChildren();
  if (previewError) {
    host.appendChild(buildErrorCard(previewError, { onRetry: () => { if (approvalsUI && approvalsUI.detailHost) renderApprovalDetail(approvalsUI.detailHost, approval); } }));
    return;
  }
  host.appendChild(buildApprovalDetail(approval, preview || {}));
}

function buildApprovalDetail(approval, preview) {
  const isPending = approval.status === 'pending';
  const text = preview.text || '';
  const assets = Array.isArray(preview.assets) ? preview.assets : [];
  const card = h('section', { class: 'card approval-detail-card' });

  card.appendChild(h('div', { class: 'detail-head' },
    h('div', { class: 'detail-heading' },
      h('div', { class: 'result-status' }, approvalStatusBadge(approval.status), badge('内容已锁定', 'primary', false)),
      h('h2', { class: 'detail-title' }, textSnippet(text, 46) || '待批准内容'),
      h('div', { class: 'detail-sub' },
        h('span', { class: 'mono' }, shortId(approval.approvalId, 20)),
        h('span', {}, `任务 ${shortId(approval.taskId, 16)}`),
        h('span', {}, `创建于 ${fmtRelative(approval.createdAt)}`),
      ),
    ),
  ));

  const bodySection = h('div', { class: 'detail-section' });
  bodySection.appendChild(h('h4', { class: 'section-title' }, icon('spark', 14), '正文预览'));
  if (text) bodySection.appendChild(h('p', { class: 'content-body' }, text));
  else bodySection.appendChild(h('div', { class: 'notice warn' }, icon('alert', 15), h('span', {}, '预览没有返回正文；请到任务详情确认内容，避免在缺少正文时批准。')));
  card.appendChild(bodySection);

  const assetsSection = h('div', { class: 'detail-section' });
  assetsSection.appendChild(h('h3', { class: 'section-title' }, icon('image', 14), `素材（${assets.length}）`));
  if (assets.length === 0) {
    assetsSection.appendChild(h('p', { class: 'card-sub' }, '本条内容没有配图，发表时会只发文字。'));
  } else {
    assetsSection.appendChild(buildAssetGrid(assets));
  }
  card.appendChild(assetsSection);

  const hashSection = h('div', { class: 'detail-section' });
  hashSection.appendChild(h('h3', { class: 'section-title' }, icon('hash', 14), '内容指纹'));
  hashSection.appendChild(hashBlock('内容哈希 · SHA-256（完整，批准即锁定）', preview.contentHash || approval.contentHash));
  hashSection.appendChild(h('div', { style: { marginTop: '12px' } }, hashBlock('素材清单哈希', preview.assetManifestHash || approval.assetManifestHash)));
  card.appendChild(hashSection);

  const metaSection = h('div', { class: 'detail-section' });
  metaSection.appendChild(h('h3', { class: 'section-title' }, icon('info', 14), '审计信息'));
  metaSection.appendChild(h('div', { class: 'meta-grid' },
    metaItem('可见范围', `${visibilityText(preview.visibility || approval.visibility)} · ${preview.visibility || approval.visibility || '—'}`),
    metaItem('目标账号', preview.accountId || approval.accountId || '—', true),
    metaItem('审批渠道', channelText(approval.channel)),
    metaItem('审批 ID', approval.approvalId || '—', true),
    metaItem('创建时间', `${fmtDateTime(approval.createdAt)}（${fmtRelative(approval.createdAt)}）`),
    metaItemNode('过期时间', h('span', {}, `${fmtDateTime(approval.expiresAt)} · 剩余 `, countdownNode(approval.expiresAt))),
    metaItem('审批状态', APPROVAL_STATUS_ZH[approval.status] || approval.status || '—'),
    metaItem('决策时间', approval.decidedAt ? fmtDateTime(approval.decidedAt) : '尚未决策'),
  ));
  card.appendChild(metaSection);

  const actions = h('div', { class: 'detail-actions' });
  actions.appendChild(h('p', { class: 'detail-actions-hint' },
    isPending
      ? '批准会锁定当前正文、图片、可见范围与目标账号；任何改写都会使审批失效。'
      : '该审批已不再是 pending 状态，不能再批准或拒绝，请刷新列表。',
  ));
  const buttons = h('div', { class: 'detail-actions-buttons' });
  if (isPending) {
    const rejectBtn = h('button', { class: 'btn btn-danger btn-lg', type: 'button' }, icon('x', 16), '拒绝');
    rejectBtn.addEventListener('click', () => openRejectModal(approval));
    const approveBtn = h('button', { class: 'btn btn-primary btn-lg', type: 'button' }, icon('shield', 17), '批准并锁定');
    approveBtn.addEventListener('click', () => openApproveModal(approval, preview));
    buttons.append(rejectBtn, approveBtn);
  } else {
    buttons.appendChild(h('button', { class: 'btn btn-outline btn-sm', type: 'button', onclick: () => refreshCurrent(true) }, icon('refresh', 14), '刷新状态'));
  }
  actions.appendChild(buttons);
  card.appendChild(actions);
  return card;
}

function metaItem(key, value, mono = false) {
  return h('div', { class: 'meta-item' }, h('span', { class: 'meta-key' }, key), h('span', { class: `meta-val${mono ? ' mono' : ''}` }, value));
}

function metaItemNode(key, valueNode) {
  return h('div', { class: 'meta-item' }, h('span', { class: 'meta-key' }, key), h('span', { class: 'meta-val' }, valueNode));
}

function buildAssetGrid(assets) {
  const grid = h('div', { class: 'asset-grid' });
  for (const asset of assets) {
    const assetId = asset.assetId || '';
    const img = h('img', {
      src: `/proxy/api/assets/${encodeURIComponent(assetId)}/raw`,
      alt: '朋友圈配图素材',
      loading: 'lazy',
      referrerpolicy: 'no-referrer',
    });
    const fallback = h('div', { class: 'asset-fallback', style: { display: 'none' } }, icon('image', 22), h('span', {}, '素材不可预览'));
    img.addEventListener('error', () => { img.style.display = 'none'; fallback.style.display = 'grid'; });
    grid.appendChild(h('div', { class: 'asset-tile' }, img, fallback));
  }
  return grid;
}

function openApproveModal(approval, preview) {
  const contentHash = (preview && preview.contentHash) || approval.contentHash || '';
  const modalContent = [
    modalSection('审批摘要',
      h('div', { class: 'modal-rows' },
        modalRow('任务', h('span', { class: 'mono' }, shortId(approval.taskId, 22))),
        modalRow('可见范围', visibilityText(preview.visibility || approval.visibility)),
        modalRow('目标账号', h('span', { class: 'mono' }, approval.accountId || '—')),
        modalRow('审批 ID', h('span', { class: 'mono' }, approval.approvalId)),
        modalRow('失效倒计时', countdownNode(approval.expiresAt)),
      ),
    ),
    modalSection('内容哈希 · SHA-256（完整）', hashBlock('', contentHash)),
    h('div', { class: 'modal-warning' }, icon('alert', 14),
      h('span', {}, '批准后，改写正文、更换图片、修改可见范围或目标账号中的任意一项，都会使本次批准失效，需要重新申请审批。'),
    ),
  ];
  openModal({
    title: '批准这条朋友圈内容？',
    subtitle: '批准会把任务推进到 APPROVED，并把当前内容哈希锁定为发表依据。',
    iconName: 'shield',
    content: modalContent,
    confirmText: '确认批准',
    confirmIcon: 'shield',
    requireCheckText: '我已核对正文、图片与可见范围，确认批准。',
    footerNote: '批准会写入审计记录',
    onConfirm: async () => api.approve(approval.approvalId, '所有者在本机客户端核对后批准'),
    after: () => {
      toast('已批准', '任务已进入 APPROVED；本次批准已锁定当前内容。', 'success');
      refreshCurrent(true);
    },
  });
}

function openRejectModal(approval) {
  const reasonInput = h('textarea', { class: 'textarea modal-textarea', maxlength: '300', placeholder: '例如：这条太像广告 / 语气不像我 / 事实依据不足（可选）' });
  const modalContent = [
    h('div', { class: 'modal-warning danger' }, icon('alert', 14),
      h('span', {}, '拒绝会作废本次审批，并把任务推进到 CANCELLED。已经锁定的内容不会被发表。'),
    ),
    modalSection('拒绝原因（可选，写入审计）', reasonInput),
  ];
  openModal({
    title: '拒绝这条内容？',
    subtitle: `审批 ${shortId(approval.approvalId, 18)} 将被作废，任务进入已取消。`,
    iconName: 'x',
    danger: true,
    content: modalContent,
    confirmText: '确认拒绝',
    onConfirm: async () => api.reject(approval.approvalId, reasonInput.value.trim()),
    after: () => {
      toast('已拒绝', '审批已作废，任务已取消。', 'success');
      refreshCurrent(true);
    },
  });
}

export { buildAssetGrid, metaItem, renderApprovals };
