import { $, h, icon } from "./dom.js";
import { refreshCurrent } from "./router.js";
import { describeError, isConnError } from "./feedback.js";
import { state } from "./state.js";
import { modeText } from "./format.js";
import { ROUTES } from "./routes.js";

function setConnection(kind, text) {
  const pill = $('#conn-pill');
  const sideDot = $('#side-conn-dot');
  const sideText = $('#side-conn-text');
  const connText = $('#conn-text');
  const pillClass = kind === 'ok' ? 'ok' : kind === 'warn' ? 'warn' : kind === 'error' ? 'error' : 'connecting';
  if (pill) { pill.className = `conn-pill ${pillClass}`; }
  if (connText) connText.textContent = text;
  if (sideDot) sideDot.className = `status-dot ${kind === 'ok' ? 'ok' : kind === 'warn' ? 'warn' : kind === 'error' ? 'error' : 'connecting'}`;
  if (sideText) sideText.textContent = text;
}

function buildBannerNode(error, { onRetry = () => refreshCurrent(true), dismissible = true } = {}) {
  const info = describeError(error);
  const retry = h('button', { class: 'btn btn-outline btn-sm', type: 'button', onclick: onRetry }, icon('refresh'), '重试');
  const dismiss = dismissible
    ? h('button', { class: 'btn btn-ghost btn-sm', type: 'button', 'aria-label': '关闭提示', onclick: (event) => { const banner = event.currentTarget.closest('.banner'); if (banner) banner.remove(); } }, icon('x', 14))
    : null;
  return h('div', { class: `banner${info.warn ? ' warn' : ''}` },
    icon('alert', 16),
    h('div', { class: 'banner-text' },
      h('div', { class: 'banner-title' }, info.title),
      h('div', { class: 'banner-detail' }, `${info.detail}${info.code ? `（${info.code}）` : ''}`),
    ),
    h('div', { class: 'banner-actions' }, retry, dismiss),
  );
}

function setBanner(error) {
  const slot = $('#banner-slot');
  if (!slot) return;
  slot.replaceChildren();
  if (!error || !isConnError(error)) return;
  slot.appendChild(buildBannerNode(error));
}

function updateChromeData() {
  const status = state.status || {};
  const control = status.control || {};
  const health = state.health || {};
  const accountId = status.accountId || '';
  const accountLabel = $('#account-label');
  if (accountLabel) {
    accountLabel.textContent = accountId ? `${accountId.slice(0, 7)}…${accountId.slice(-4)}` : '账号未确认';
    const chip = $('#account-chip');
    if (chip) chip.title = accountId ? `当前朋友圈账号：${accountId.slice(0, 7)}…${accountId.slice(-4)}` : '尚未确认朋友圈账号';
  }
  const mode = control.publishMode || health.publishMode || '';
  const modeBadge = $('#mode-badge');
  if (modeBadge) {
    modeBadge.textContent = mode ? modeText(mode) : '模式 —';
    modeBadge.title = mode ? `发布模式：${mode}（${modeText(mode)}）` : '发布模式未知';
  }
  const badge = $('#nav-approval-badge');
  const pendingCount = Array.isArray(state.approvals) ? state.approvals.length : 0;
  if (badge) {
    badge.textContent = String(pendingCount);
    badge.hidden = pendingCount === 0;
  }
  if (state.client && state.client.version) {
    const version = $('#side-version');
    if (version) version.textContent = String(state.client.version);
  }
}

function setChrome(route) {
  const meta = ROUTES[route.name] || ROUTES.dashboard;
  document.querySelectorAll('.nav-item').forEach((item) => {
    const active = item.dataset.nav === route.name;
    item.classList.toggle('active', active);
    if (active) item.setAttribute('aria-current', 'page');
    else item.removeAttribute('aria-current');
  });
  const title = $('#page-title');
  const subtitle = $('#page-subtitle');
  if (title) title.textContent = meta.title;
  if (subtitle) subtitle.textContent = meta.subtitle;
  document.title = `${meta.title} · DSH Moments`;
}

function refreshButtonSpin(active) {
  const btn = $('#refresh-btn');
  if (!btn) return;
  btn.classList.toggle('is-spinning', active);
  btn.setAttribute('aria-busy', String(active));
  btn.title = active ? '正在刷新；再次点击会在完成后重新读取' : '重新读取当前页面';
}

export { refreshButtonSpin, setBanner, setChrome, setConnection, updateChromeData };
