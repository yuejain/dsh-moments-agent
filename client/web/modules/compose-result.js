import { buildAssetGrid } from "./approvals.js";
import { draftOutcome } from "./draft-outcome.js";
import { $, badge, copyButton, h, hashBlock, icon, shortHash, shortId, stateBadge } from "./dom.js";
import { state } from "./state.js";
import { buildErrorCard } from "./feedback.js";
import { refreshCreatePanels, submitCreate } from "./compose.js";
import { countdownNode, fmtRelative, visibilityText } from "./format.js";

function renderCreateResult() {
  const slot = $('#create-result');
  if (!slot) return;
  slot.replaceChildren();
  const info = state.create;
  if (info.running) {
    slot.appendChild(h('section', { class: 'card result-card' },
      h('div', { class: 'card-head' },
        h('div', {}, h('h3', { class: 'card-title' }, icon('spark'), '正在生成草稿'), h('p', { class: 'card-sub' }, '模型返回前会显示骨架占位，不会假装成功')),
      ),
      h('div', { class: 'card-body' },
        h('div', { class: 'skeleton sk-line w40 lg' }),
        h('div', { class: 'skeleton sk-line w80' }),
        h('div', { class: 'skeleton sk-line w60' }),
        h('div', { class: 'skeleton sk-block', style: { marginTop: '16px' } }),
        h('div', { class: 'skeleton sk-line w80' }),
        h('div', { class: 'skeleton sk-line w60' }),
        h('div', { class: 'skeleton sk-line w40' }),
      ),
    ));
    return;
  }
  if (info.error) {
    slot.appendChild(buildErrorCard(info.error, { onRetry: submitCreate, retryLabel: '重试一键创作' }));
    return;
  }
  const result = info.result;
  if (!result) return;
  if (result.silent) {
    slot.appendChild(h('section', { class: 'card' },
      h('div', { class: 'card-head' },
        h('div', {}, h('h3', { class: 'card-title' }, icon('info'), '本次未生成草稿'), h('p', { class: 'card-sub' }, '本次创作已结束')),
      ),
      h('div', { class: 'card-body' },
        h('div', { class: 'warning-box' }, icon('info'), h('span', {}, result.reason || '没有给出原因。')),
        h('div', { class: 'result-actions' },
          h('button', { class: 'btn btn-outline btn-sm', type: 'button', onclick: () => { state.create.result = null; refreshCreatePanels(); } }, icon('refresh'), '重新填写'),
        ),
      ),
    ));
    return;
  }
  const detail = result.detail || null;
  const task = (detail && detail.task) || null;
  const draft = (detail && detail.draft) || null;
  const review = result.review || {};
  const approvalWrapper = result.approval || null;
  const approval = (approvalWrapper && approvalWrapper.approval) || (detail && detail.approval) || null;
  const passed = Boolean(review.passed);
  const outcome = draftOutcome(result);

  const card = h('section', { class: 'card result-card' });
  card.appendChild(h('div', { class: 'card-head' },
    h('div', {},
      h('h3', { class: 'card-title' }, icon(passed ? 'check' : 'info'), outcome.title),
      outcome.description ? h('p', { class: 'card-sub' }, outcome.description) : null,
    ),
    h('div', { class: 'result-status' },
      task ? stateBadge(task.state) : null,
      result.review ? badge(passed ? '审核通过' : '审核未通过', passed ? 'ok' : 'warn') : null,
    ),
  ));

  const body = h('div', { class: 'card-body' });
  if (draft && draft.text) {
    body.appendChild(h('div', { class: 'draft-box' },
      h('div', { class: 'draft-box-head' },
        h('span', {}, `v${draft.version || 1}`),
        h('span', {}, '语气：'),
        h('span', {}, draft.tone || '未指定'),
        h('span', { class: 'task-time' }, fmtRelative(draft.updatedAt || draft.createdAt)),
      ),
      h('p', { class: 'content-body' }, draft.text),
    ));
    body.appendChild(h('div', { class: 'result-meta' },
      h('span', { class: 'badge badge-muted' }, `${String(draft.text).length} 字`),
      h('span', { class: 'badge badge-muted' }, `任务 ${shortId(task && task.taskId, 14)}`),
    ));
  }
  if (detail?.assets?.length) body.appendChild(buildAssetGrid(detail.assets));
  if (Array.isArray(review.notes) && review.notes.length > 0) {
    const notes = h('div', { class: 'review-notes' });
    for (const note of review.notes) {
      notes.appendChild(h('div', { class: `review-note${passed ? '' : ' warn'}` }, icon(passed ? 'check' : 'alert', 14), h('span', {}, String(note))));
    }
    body.appendChild(notes);
  }
  if (Array.isArray(review.flags) && review.flags.length > 0) {
    body.appendChild(h('div', { class: 'warning-box', style: { marginTop: '12px' } }, icon('alert'), h('span', {}, `风险标记：${review.flags.map(String).join('、')}`)));
  }
  if (approval) {
    body.appendChild(h('div', { class: 'approval-summary' },
      h('div', { class: 'summary-tile' }, h('div', { class: 'summary-key' }, '审批 ID'), h('div', { class: 'summary-val mono' }, approval.approvalId || '—')),
      h('div', { class: 'summary-tile' }, h('div', { class: 'summary-key' }, '过期倒计时'), h('div', { class: 'summary-val' }, countdownNode(approval.expiresAt))),
      h('div', { class: 'summary-tile' }, h('div', { class: 'summary-key' }, '可见范围'), h('div', { class: 'summary-val' }, visibilityText(approval.visibility))),
      h('div', { class: 'summary-tile' }, h('div', { class: 'summary-key' }, '内容哈希（前 16 位）'), h('div', { class: 'summary-val mono' }, shortHash(approval.contentHash, 16))),
    ));
    body.appendChild(h('div', { style: { marginTop: '14px' } }, hashBlock('内容哈希 · SHA-256（完整）', approval.contentHash)));
  }
  const actions = h('div', { class: 'result-actions' });
  if (draft && draft.text) {
    actions.appendChild(copyButton(() => draft.text, { label: '复制全文', size: 'md' }));
  }
  if (approval) {
    actions.appendChild(h('a', { class: 'btn btn-primary btn-sm', href: `#/approvals/${encodeURIComponent(approval.approvalId)}` }, icon('inbox', 14), '前往待审批'));
  }
  if (task) {
    actions.appendChild(h('a', { class: 'btn btn-outline btn-sm', href: `#/tasks/${encodeURIComponent(task.taskId)}` }, icon('arrow-right', 14), '查看任务'));
  }
  actions.appendChild(h('button', {
    class: 'btn btn-ghost btn-sm',
    type: 'button',
    onclick: () => {
      state.create.result = null;
      refreshCreatePanels();
    },
  }, icon('sparkles', 14), '再生成一次'));
  if (actions.childElementCount > 0) body.appendChild(actions);
  card.appendChild(body);
  slot.appendChild(card);
}

export { renderCreateResult };
