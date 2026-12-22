import { approvalStatusBadge, attemptStateBadge, badge, copyButton, h, hashBlock, icon, shortHash, shortId } from "./dom.js";
import { AUDIT_ACTION_ZH, STATE_ZH } from "./labels.js";
import { actorText, fmtClock, fmtDateTime, fmtRelative, sourceTypeText, visibilityText } from "./format.js";
import { buildAssetGrid, metaItem } from "./approvals.js";
import { openVerifyModal } from "./task-actions.js";
import { state } from "./state.js";

const AUDIT_TONE = {
  approval_approved: 'ok',
  approval_rejected: 'danger',
  approval_consumed: 'info',
  desktop_prepared: 'ok',
  publish_uncertain: 'warn',
  uncertain_resolved: 'info',
  autonomous_cycle_failed: 'danger',
  owner_command_failed: 'danger',
  draft_reviewed: 'info',
  approval_requested: 'info',
  idea_created: 'ok',
};

const AUDIT_ICON = {
  state_transition: 'arrow-right',
  idea_created: 'spark',
  idea_rejected: 'x',
  idea_silence: 'info',
  draft_reviewed: 'shield',
  approval_requested: 'inbox',
  approval_approved: 'check',
  approval_rejected: 'x',
  approval_consumed: 'check',
  desktop_prepared: 'monitor',
  publish_uncertain: 'alert',
  uncertain_resolved: 'info',
  autonomous_cycle_failed: 'alert',
  owner_command_failed: 'alert',
};

function auditTone(event) {
  const explicit = AUDIT_TONE[event.action];
  if (explicit) return explicit;
  if (event.action === 'state_transition') {
    if (event.nextState === 'PUBLISHED') return 'ok';
    if (event.nextState === 'FAILED') return 'danger';
    if (event.nextState === 'CANCELLED' || event.nextState === 'EXPIRED') return 'muted';
    if (event.nextState === 'READY_FOR_APPROVAL') return 'warn';
  }
  return 'muted';
}

function buildTimelineSection(audit) {
  const section = h('div', { class: 'detail-section' });
  section.appendChild(h('h3', { class: 'section-title' }, icon('clock', 14), `状态时间线（${audit.length}）`));
  if (!Array.isArray(audit) || audit.length === 0) {
    section.appendChild(h('p', { class: 'card-sub' }, '还没有审计事件。'));
    return section;
  }
  const timeline = h('div', { class: 'timeline' });
  audit.forEach((event, index) => {
    const tone = auditTone(event);
    const transition = event.previousState || event.nextState
      ? h('span', { class: 'tl-transition' },
        event.previousState ? (STATE_ZH[event.previousState] || event.previousState) : '—',
        icon('arrow-right', 10),
        event.nextState ? (STATE_ZH[event.nextState] || event.nextState) : '—',
      )
      : null;
    timeline.appendChild(h('div', { class: `tl-item${index === 0 ? ' latest' : ''}`, dataset: { tone } },
      h('div', { class: 'tl-dot' }, icon(AUDIT_ICON[event.action] || 'info', 11)),
      h('div', {},
        h('div', { class: 'tl-head' },
          h('span', {}, AUDIT_ACTION_ZH[event.action] || event.action || '事件'),
          h('span', { class: 'tl-action-code' }, event.action || ''),
          transition,
          h('span', { class: 'tl-time', title: fmtDateTime(event.at) }, fmtClock(event.at)),
          h('span', { class: 'tl-actor' }, actorText(event.actor)),
        ),
        event.reason ? h('p', { class: 'tl-reason' }, event.reason) : null,
      ),
    ));
  });
  section.appendChild(timeline);
  return section;
}

function buildIdeaSection(idea) {
  const section = h('div', { class: 'detail-section' });
  section.appendChild(h('h3', { class: 'section-title' }, icon('spark', 14), '想法 idea'));
  if (!idea) {
    section.appendChild(h('p', { class: 'card-sub' }, '该任务没有想法记录。'));
    return section;
  }
  section.appendChild(h('div', { class: 'meta-grid' },
    metaItem('主题', idea.topic || '—'),
    metaItem('来源类型', `${sourceTypeText(idea.sourceType)} · ${idea.sourceType || '—'}`),
    metaItem('来源依据', idea.sourceEvidence || '—'),
    metaItem('创作动机', idea.motivation || '—'),
  ));
  section.appendChild(h('div', { class: 'idea-scores' },
    scoreChip('新颖度 novelty', idea.noveltyScore),
    scoreChip('人格一致性 persona', idea.personaScore),
    scoreChip('相关性 relevance', idea.relevanceScore),
    scoreChip('风险标记', Array.isArray(idea.riskFlags) && idea.riskFlags.length > 0 ? idea.riskFlags.join('、') : '无'),
  ));
  return section;
}

function scoreChip(label, value) {
  const display = typeof value === 'number' ? value.toFixed(2) : String(value ?? '—');
  return h('span', { class: 'score-chip' }, `${label} `, h('b', {}, display));
}

function buildDraftSection(draft, versions) {
  const section = h('div', { class: 'detail-section' });
  section.appendChild(h('h3', { class: 'section-title' }, icon('sparkles', 14), '草稿 draft'));
  if (!draft) {
    section.appendChild(h('p', { class: 'card-sub' }, '还没有草稿。'));
    return section;
  }
  const box = h('div', { class: 'draft-box' });
  box.appendChild(h('div', { class: 'draft-box-head' },
    badge(`v${draft.version || 1}`, 'muted', false),
    h('span', {}, `语气：${draft.tone || '未指定'}`),
    h('span', { class: 'task-time' }, fmtRelative(draft.updatedAt || draft.createdAt)),
  ));
  box.appendChild(h('p', { class: 'content-body' }, draft.text || '（空草稿）'));
  box.appendChild(h('div', { class: 'result-actions' },
    copyButton(() => draft.text || '', { label: '复制草稿', size: 'md' }),
    draft.text ? h('span', { class: 'badge badge-muted' }, `${String(draft.text).length} 字`) : null,
  ));
  section.appendChild(box);
  if (Array.isArray(versions) && versions.length > 1) {
    const details = h('details', { class: 'versions' },
      h('summary', {}, icon('chevron', 12), `历史版本（${versions.length}）`),
    );
    for (const version of versions) {
      details.appendChild(h('div', { class: 'version-item' },
        h('div', { class: 'version-meta' },
          h('span', {}, `v${version.version}`),
          h('span', {}, fmtDateTime(version.createdAt)),
          h('span', { class: 'mono', title: version.contentHash }, `哈希 ${shortHash(version.contentHash, 12)}`),
        ),
        h('p', { class: 'version-text' }, version.text || ''),
      ));
    }
    section.appendChild(details);
  }
  return section;
}

function buildAssetsSection(assets) {
  const section = h('div', { class: 'detail-section' });
  section.appendChild(h('h3', { class: 'section-title' }, icon('image', 14), `素材（${assets.length}）`));
  if (!Array.isArray(assets) || assets.length === 0) {
    section.appendChild(h('p', { class: 'card-sub' }, '该任务没有配图素材；发表时只会发送文字。'));
    return section;
  }
  section.appendChild(buildAssetGrid(assets));
  const meta = h('div', { class: 'asset-meta' });
  for (const asset of assets) {
    meta.appendChild(h('span', {},
      h('span', { class: 'mono' }, shortId(asset.assetId, 14)),
      ' · ', asset.mime || 'image', ' · ', `${asset.width || '?'}×${asset.height || '?'}`,
      ' · ', `sha256 ${shortHash(asset.sha256, 12)}`,
      asset.source ? ` · ${asset.source}` : '',
    ));
  }
  section.appendChild(meta);
  return section;
}

function buildTaskApprovalsSection(approvals) {
  const section = h('div', { class: 'detail-section' });
  section.appendChild(h('h3', { class: 'section-title' }, icon('inbox', 14), `审批（${approvals.length}）`));
  if (approvals.length === 0) {
    section.appendChild(h('p', { class: 'card-sub' }, '该任务还没有审批记录。'));
    return section;
  }
  const list = h('div', { class: 'approval-chip-list' });
  for (const approval of approvals) {
    list.appendChild(h('div', { class: 'approval-chip' },
      approvalStatusBadge(approval.status),
      h('span', { class: 'mono', title: approval.approvalId }, shortId(approval.approvalId, 22)),
      h('div', { class: 'approval-chip-meta' },
        h('span', {}, `到期 ${fmtDateTime(approval.expiresAt)}`),
        h('span', { class: 'mono', title: approval.contentHash }, `哈希 ${shortHash(approval.contentHash, 12)}`),
      ),
    ));
  }
  section.appendChild(list);
  const latest = approvals[approvals.length - 1];
  if (latest && latest.contentHash) {
    section.appendChild(h('div', { style: { marginTop: '12px' } }, hashBlock('最近一次审批的内容哈希', latest.contentHash)));
  }
  return section;
}

function buildAttemptsSection(attempts) {
  const section = h('div', { class: 'detail-section' });
  section.appendChild(h('h3', { class: 'section-title' }, icon('send', 14), `发布尝试（${attempts.length}）`));
  if (attempts.length === 0) {
    section.appendChild(h('p', { class: 'card-sub' }, '还没有发布尝试。准备朋友圈界面不会自动产生发布尝试。'));
    return section;
  }
  const list = h('div', { class: 'attempt-list' });
  for (const attempt of attempts) {
    const item = h('div', { class: 'attempt-item' });
    item.appendChild(h('div', { class: 'attempt-head' },
      attemptStateBadge(attempt.state),
      h('span', { class: 'mono' }, shortId(attempt.attemptId, 24)),
      h('span', { class: 'badge badge-muted' }, attempt.mode || '—'),
    ));
    item.appendChild(h('div', { class: 'attempt-meta' },
      h('span', {}, `创建 ${fmtDateTime(attempt.createdAt)}`),
      h('span', {}, `更新 ${fmtRelative(attempt.updatedAt)}`),
      attempt.errorCode ? h('span', { class: 'error-code' }, attempt.errorCode) : null,
    ));
    if (attempt.verification) {
      item.appendChild(h('div', { class: 'attempt-verify' },
        h('div', { class: 'verify-tile' }, '核验结果', h('b', {}, attempt.verification.verified ? '已确认发表' : '未确认')),
        h('div', { class: 'verify-tile' }, '核验方式', h('b', {}, attempt.verification.method || '—')),
        h('div', { class: 'verify-tile' }, '发表时间', h('b', {}, attempt.verification.publishedAt ? fmtDateTime(attempt.verification.publishedAt) : '—')),
        h('div', { class: 'verify-tile' }, '证据文件', h('b', { class: 'mono' }, attempt.verification.evidencePath || '—')),
      ));
    }
    const actions = h('div', { class: 'attempt-actions' });
    const verifyBtn = h('button', { class: 'btn btn-outline btn-sm', type: 'button' }, icon('check', 13), '核验这次尝试');
    verifyBtn.addEventListener('click', () => openVerifyModal(state.taskSel, attempt));
    actions.appendChild(verifyBtn);
    item.appendChild(actions);
    list.appendChild(item);
  }
  section.appendChild(list);
  return section;
}

function buildImageTasksSection(imageTasks) {
  const section = h('div', { class: 'detail-section' });
  section.appendChild(h('h3', { class: 'section-title' }, icon('image', 14), `图片任务（${imageTasks.length}）`));
  const list = h('div', { class: 'image-task-list' });
  for (const task of imageTasks) {
    list.appendChild(h('div', { class: 'image-task' },
      h('p', { class: 'image-task-prompt' }, task.prompt || '（没有提示词）'),
      h('div', { class: 'image-task-meta' },
        h('span', {}, `provider ${task.provider || '—'}`),
        h('span', {}, `状态 ${task.status || '—'}`),
        h('span', {}, task.requiresUserAction ? '需要用户操作' : '自动处理'),
        h('span', {}, `比例 ${task.aspectRatio || '—'}`),
        task.lastError ? h('span', { class: 'error-code' }, task.lastError) : null,
      ),
    ));
  }
  section.appendChild(list);
  return section;
}

function buildTechnicalSection(task, preview) {
  const section = h('div', { class: 'detail-section' });
  section.appendChild(h('h3', { class: 'section-title' }, icon('hash', 14), '技术标识'));
  section.appendChild(h('div', { class: 'meta-grid' },
    metaItem('任务 ID', task.taskId || '—', true),
    metaItem('可见范围', `${visibilityText(task.visibility)} · ${task.visibility || '—'}`),
    metaItem('目标账号', task.accountId || '—', true),
    metaItem('审批 ID', task.approvalId || '—', true),
    metaItem('创建时间', fmtDateTime(task.createdAt)),
    metaItem('更新时间', fmtDateTime(task.updatedAt)),
  ));
  const hashHost = h('div', { style: { marginTop: '14px', display: 'flex', flexDirection: 'column', gap: '10px' } });
  hashHost.appendChild(hashBlock('内容哈希 contentHash', (preview && preview.contentHash) || task.contentHash));
  hashHost.appendChild(hashBlock('素材清单哈希 assetManifestHash', (preview && preview.assetManifestHash) || task.assetManifestHash));
  section.appendChild(hashHost);
  return section;
}

export { buildAssetsSection, buildAttemptsSection, buildDraftSection, buildIdeaSection, buildImageTasksSection, buildTaskApprovalsSection, buildTechnicalSection, buildTimelineSection };
