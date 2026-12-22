import { $, h, icon } from "./dom.js";
import { ApiError } from "./api.js";

function toast(title, text = '', tone = 'info', { duration = 4800 } = {}) {
  const stack = $('#toast-stack');
  if (!stack) return;
  const iconName = tone === 'success' ? 'check' : tone === 'error' ? 'alert' : tone === 'warn' ? 'alert' : 'info';
  const node = h('div', { class: `toast ${tone}`, role: 'alert' },
    h('div', { class: 'toast-icon' }, icon(iconName, 15)),
    h('div', { class: 'toast-body' },
      h('div', { class: 'toast-title' }, title),
      text ? h('p', { class: 'toast-text' }, text) : null,
    ),
    h('button', { class: 'toast-close', type: 'button', 'aria-label': '关闭通知' }, icon('x', 13)),
  );
  let closed = false;
  const close = () => {
    if (closed) return;
    closed = true;
    node.classList.add('leaving');
    window.setTimeout(() => node.remove(), 220);
  };
  node.querySelector('.toast-close').addEventListener('click', close);
  stack.appendChild(node);
  window.setTimeout(close, duration);
}

function describeError(error) {
  const err = error instanceof ApiError
    ? error
    : new ApiError('UNKNOWN', (error && error.message) || '未知错误', { kind: 'business' });
  switch (err.kind) {
    case 'network':
      return {
        title: '无法连接本地客户端服务',
        detail: err.message,
        hint: '请确认 DSH Moments 客户端服务仍在运行（默认 http://127.0.0.1:18770/），然后点击重试。',
        code: err.code,
        warn: false,
      };
    case 'timeout':
      return {
        title: '请求超时',
        detail: err.message,
        hint: '管理 API 可能正在执行模型调用或桌面操作。请稍后到任务页查看结果，再决定是否重试。',
        code: err.code,
        warn: true,
      };
    case 'auth':
      return {
        title: '管理令牌不可用',
        detail: err.message,
        hint: '客户端只从 tokenFile 读取令牌并在服务端注入；请确认 DSH 插件已启用 adminServer、令牌文件存在。',
        code: err.code,
        warn: true,
      };
    case 'proxy':
      return {
        title: '插件管理 API 不可达',
        detail: err.message,
        hint: '本地客户端服务正常，但代理到插件管理 API（默认 127.0.0.1:18766）失败。请确认 DSH Moments 插件在运行。',
        code: err.code,
        warn: true,
      };
    case 'server':
      return {
        title: '管理 API 返回错误',
        detail: err.message,
        hint: '错误来自插件后端（HTTP 5xx）。客户端不会把失败当作成功，请核对任务详情或插件日志。',
        code: err.code,
        warn: false,
      };
    default:
      return {
        title: '操作未完成',
        detail: err.message,
        hint: '后端返回业务错误（ok=false）。错误码原样展示，未执行任何成功假设。',
        code: err.code,
        warn: false,
      };
  }
}

function isConnError(error) {
  return error instanceof ApiError && ['network', 'timeout', 'auth', 'proxy'].includes(error.kind);
}

function buildErrorCard(error, { onRetry = null, retryLabel = '重试' } = {}) {
  const info = describeError(error);
  const card = h('div', { class: 'card error-card' },
    h('div', { class: 'card-body' },
      h('div', { class: 'error-head' },
        h('div', { class: 'error-icon' }, icon('alert', 17)),
        h('div', {},
          h('h3', { class: 'error-title' }, info.title),
          h('p', { class: 'error-msg' }, info.detail || '没有更多错误信息。'),
          h('div', { class: 'error-meta' },
            info.code ? h('code', { class: 'error-code' }, String(info.code)) : null,
            error instanceof ApiError && error.status ? h('span', { class: 'badge badge-muted' }, `HTTP ${error.status}`) : null,
          ),
          h('p', { class: 'error-hint' }, info.hint),
          h('div', { class: 'error-actions' },
            onRetry ? h('button', { class: 'btn btn-outline btn-sm', type: 'button', onclick: onRetry }, icon('refresh'), retryLabel) : null,
          ),
        ),
      ),
    ),
  );
  return card;
}

function renderModalError(host, error) {
  const info = describeError(error);
  host.replaceChildren(
    h('div', { class: 'modal-error' },
      h('div', { class: 'modal-error-title' }, icon('alert', 14), info.title),
      h('p', { class: 'modal-error-msg' }, info.detail || '没有更多错误信息。'),
      info.code ? h('code', { class: 'modal-error-code' }, String(info.code)) : null,
      h('p', { class: 'modal-error-msg' }, info.hint),
    ),
  );
}

export { buildErrorCard, describeError, isConnError, renderModalError, toast };
