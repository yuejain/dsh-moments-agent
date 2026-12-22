import { $, badge, emptyState, h, icon, pageSkeleton, shortHash, shortId } from "./dom.js";
import { api } from "./api.js";
import { loadClientInfo } from "./snapshot.js";
import { session, state } from "./state.js";
import { buildErrorCard } from "./feedback.js";
import { refreshCurrent } from "./router.js";
import { fmtDateTime, fmtRelative, sourceTypeText, visibilityText } from "./format.js";

async function renderHistory(token) {
  const page = $('#page');
  if (page.childElementCount === 0) page.appendChild(pageSkeleton());
  const results = await Promise.allSettled([api.history(20), loadClientInfo()]);
  const historyResult = results[0];
  if (token !== session.renderSeq) return;
  if (historyResult.status === 'rejected') {
    page.replaceChildren(h('div', { class: 'page' }, buildErrorCard(historyResult.reason, { onRetry: () => refreshCurrent(true) })));
    return;
  }
  const history = historyResult.value || { published: [], ideas: [] };
  state.history = history;
  const published = Array.isArray(history.published) ? history.published : [];
  const ideas = Array.isArray(history.ideas) ? history.ideas : [];
  const root = h('div', { class: 'page' });
  const layout = h('div', { class: 'history-layout' });

  const publishedCard = h('section', { class: 'card' });
  publishedCard.appendChild(h('div', { class: 'card-head' },
    h('div', {}, h('h3', { class: 'card-title' }, icon('clock'), '发表历史'), h('p', { class: 'card-sub' }, `已发表 ${published.length} 条`)),
    h('button', { class: 'btn btn-ghost btn-sm', type: 'button', onclick: () => refreshCurrent(true) }, icon('refresh', 14), '刷新'),
  ));
  const publishedBody = h('div', { class: 'card-body' });
  if (published.length === 0) {
    publishedBody.appendChild(emptyState({
      iconName: 'send',
      title: '还没有已发表的朋友圈',
      text: '当一条内容真正发表并通过核验后，会出现在这里。是否允许发表由设置页的三级模式决定。',
      action: h('a', { class: 'btn btn-outline btn-sm', href: '#/tasks' }, icon('layers', 14), '查看批准中的任务'),
    }));
  } else {
    const list = h('div', { class: 'published-list' });
    for (const post of published) {
      list.appendChild(h('div', { class: 'published-item' },
        h('div', { class: 'published-dot' }, icon('check', 11)),
        h('div', { class: 'published-card' },
          h('div', { class: 'published-head' },
            h('span', {}, fmtDateTime(post.publishedAt)),
            post.verified ? badge('已核验', 'ok') : badge('未核验', 'warn'),
            h('span', {}, visibilityText(post.visibility)),
            h('span', { class: 'mono', title: post.contentHash }, `哈希 ${shortHash(post.contentHash, 12)}`),
          ),
          h('p', { class: 'published-text' }, post.text || ''),
          h('div', { class: 'published-meta' },
            h('span', {}, `账号 ${post.accountId || '—'}`),
            h('span', { class: 'mono' }, post.taskId || '—'),
            h('span', { class: 'mono' }, `attempt ${shortId(post.attemptId, 14)}`),
          ),
        ),
      ));
    }
    publishedBody.appendChild(list);
  }
  publishedCard.appendChild(publishedBody);
  layout.appendChild(publishedCard);

  const ideasCard = h('section', { class: 'card' });
  ideasCard.appendChild(h('div', { class: 'card-head' },
    h('div', {}, h('h3', { class: 'card-title' }, icon('spark'), '候选主题'), h('p', { class: 'card-sub' }, `最近 ${ideas.length} 条想法记录`)),
  ));
  const ideasBody = h('div', { class: 'card-body' });
  if (ideas.length === 0) {
    ideasBody.appendChild(emptyState({ iconName: 'spark', title: '还没有候选主题', text: '去创作页生成第一条候选内容；模型也可能选择沉默。' }));
  } else {
    const list = h('div', { class: 'idea-list' });
    for (const idea of ideas) {
      const linkedTask = state.tasks.find((item) => item.task && item.task.taskId === idea.taskId);
      list.appendChild(h('div', { class: 'idea-card' },
        h('p', { class: 'idea-topic' }, idea.topic || '未命名想法'),
        h('p', { class: 'idea-motivation' }, idea.motivation || ''),
        h('div', { class: 'idea-meta' },
          h('span', {}, sourceTypeText(idea.sourceType)),
          h('span', {}, fmtRelative(idea.createdAt)),
          typeof idea.noveltyScore === 'number' ? h('span', {}, `novelty ${idea.noveltyScore.toFixed(2)}`) : null,
          linkedTask ? h('a', { class: 'idea-link', href: `#/tasks/${encodeURIComponent(idea.taskId)}` }, '查看任务', icon('arrow-right', 11)) : null,
        ),
      ));
    }
    ideasBody.appendChild(list);
  }
  ideasCard.appendChild(ideasBody);
  layout.appendChild(ideasCard);

  root.appendChild(layout);
  page.replaceChildren(root);
}

export { renderHistory };
