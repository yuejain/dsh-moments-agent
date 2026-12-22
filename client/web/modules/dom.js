import { ADAPTER_TONE, APPROVAL_STATUS_TONE, APPROVAL_STATUS_ZH, ATTEMPT_STATE_ZH, ATTEMPT_TONE, STATE_TONE, STATE_ZH, SVG_NS } from "./labels.js";
import { toast } from "./feedback.js";

const $ = (selector, root = document) => root.querySelector(selector);

function appendChildren(parent, children) {
  for (const child of children) {
    if (child === null || child === undefined || child === false) continue;
    if (Array.isArray(child)) appendChildren(parent, child);
    else if (child instanceof Node) parent.appendChild(child);
    else parent.appendChild(document.createTextNode(String(child)));
  }
}

/** replaceChildren 会把 null 转成字符串 "null"，这里统一安全替换。 */
function setChildren(node, ...children) {
  node.replaceChildren();
  appendChildren(node, children);
}

/** 创建元素：class / text / style / dataset / on* / 普通属性。 */
function h(tag, props, ...children) {
  const node = document.createElement(tag);
  if (props) {
    for (const [key, value] of Object.entries(props)) {
      if (value === null || value === undefined || value === false) continue;
      if (key === 'class') node.className = value;
      else if (key === 'text') node.textContent = value;
      else if (key === 'value') node.value = value;
      else if (key === 'checked') node.checked = Boolean(value);
      else if (key === 'disabled') node.disabled = Boolean(value);
      else if (key === 'dataset') Object.assign(node.dataset, value);
      else if (key === 'style' && typeof value === 'object') Object.assign(node.style, value);
      else if (key.startsWith('on') && typeof value === 'function') {
        node.addEventListener(key.slice(2).toLowerCase(), value);
      } else if (value === true) node.setAttribute(key, '');
      else node.setAttribute(key, String(value));
    }
  }
  appendChildren(node, children);
  return node;
}

/** 图标：只使用本文件静态 SVG sprite 的 id。 */
function icon(name, size = 18) {
  const svg = document.createElementNS(SVG_NS, 'svg');
  svg.setAttribute('class', 'icon');
  svg.setAttribute('viewBox', '0 0 24 24');
  svg.setAttribute('width', String(size));
  svg.setAttribute('height', String(size));
  svg.setAttribute('aria-hidden', 'true');
  svg.setAttribute('focusable', 'false');
  const use = document.createElementNS(SVG_NS, 'use');
  use.setAttribute('href', '#i-' + name);
  svg.appendChild(use);
  return svg;
}

function badge(label, tone = 'muted', withDot = true) {
  return h('span', { class: `badge badge-${tone}` }, withDot ? h('span', { class: 'dot' }) : null, label);
}

function stateBadge(stateValue) {
  const value = stateValue ? String(stateValue) : '';
  return h(
    'span',
    { class: `badge badge-${STATE_TONE[value] || 'muted'}`, title: value || '未知状态' },
    h('span', { class: 'dot' }),
    STATE_ZH[value] || value || '未知',
  );
}

function approvalStatusBadge(status) {
  const value = status ? String(status) : '';
  return badge(APPROVAL_STATUS_ZH[value] || value || '未知', APPROVAL_STATUS_TONE[value] || 'muted');
}

function attemptStateBadge(stateValue) {
  const value = stateValue ? String(stateValue) : '';
  return badge(ATTEMPT_STATE_ZH[value] || value || '未知', ATTEMPT_TONE[value] || 'muted');
}

function adapterTone(status) {
  return ADAPTER_TONE[status] || 'muted';
}

function statusDot(tone) {
  return h('span', { class: `status-dot ${tone === 'error' ? 'error' : tone}` });
}

function pageSkeleton(kind = 'default') {
  const root = h('div', { class: 'page' });
  if (kind === 'dashboard') {
    root.appendChild(h('div', { class: 'skeleton', style: { height: '168px', borderRadius: '20px' } }));
    const grid = h('div', { class: 'grid' });
    for (let i = 0; i < 3; i += 1) {
      grid.appendChild(h('div', { class: 'col-4' }, h('div', { class: 'skeleton sk-card' })));
    }
    root.appendChild(grid);
    const grid2 = h('div', { class: 'grid' });
    grid2.appendChild(h('div', { class: 'col-7' }, h('div', { class: 'skeleton sk-card', style: { height: '260px' } })));
    grid2.appendChild(h('div', { class: 'col-5' }, h('div', { class: 'skeleton sk-card', style: { height: '260px' } })));
    root.appendChild(grid2);
    return root;
  }
  const card = h('div', { class: 'card' }, h('div', { class: 'card-body' },
    h('div', { class: 'skeleton sk-line w40 lg' }),
    h('div', { class: 'skeleton sk-line w80' }),
    h('div', { class: 'skeleton sk-line w60' }),
    h('div', { class: 'skeleton sk-line w80' }),
    h('div', { class: 'skeleton sk-block', style: { marginTop: '18px' } }),
  ));
  root.appendChild(card);
  root.appendChild(h('div', { class: 'skeleton sk-card' }));
  return root;
}

function emptyState({ iconName = 'info', title = '暂无内容', text = '', action = null }) {
  return h('div', { class: 'empty' },
    h('div', { class: 'empty-art' }, icon(iconName, 25)),
    h('h3', {}, title),
    text ? h('p', {}, text) : null,
    action || null,
  );
}

function summaryTile(key, valueNode) {
  return h('div', { class: 'summary-tile' },
    h('div', { class: 'summary-key' }, key),
    h('div', { class: `summary-val${typeof valueNode === 'string' ? '' : ''}` }, valueNode),
  );
}

function copyButton(getText, { label = '复制', size = 'sm' } = {}) {
  const btn = h('button', { class: `btn ${size === 'sm' ? 'btn-ghost btn-sm' : 'btn-outline'}`, type: 'button', title: label }, icon('copy'), label);
  btn.addEventListener('click', async (event) => {
    event.stopPropagation();
    await copyText(getText());
  });
  return btn;
}

async function copyText(text) {
  const value = String(text ?? '');
  if (!value) {
    toast('没有可复制的内容', '', 'warn');
    return;
  }
  try {
    await navigator.clipboard.writeText(value);
    toast('已复制到剪贴板', value.length > 64 ? `${value.slice(0, 64)}…` : value, 'success');
  } catch {
    // 剪贴板权限不可用时的兜底：临时 textarea + execCommand（仅本机回环页面）
    const area = h('textarea', { style: { position: 'fixed', left: '-9999px', top: '0', opacity: '0' } });
    area.value = value;
    document.body.appendChild(area);
    area.select();
    let ok = false;
    try { ok = document.execCommand('copy'); } catch { ok = false; }
    area.remove();
    if (ok) toast('已复制到剪贴板', '', 'success');
    else toast('复制失败', '浏览器拒绝了剪贴板访问，请手动选择文本复制。', 'error');
  }
}

function shortId(value, head = 12) {
  const text = value ? String(value) : '';
  if (text.length <= head + 8) return text || '—';
  return `${text.slice(0, head)}…${text.slice(-4)}`;
}

function shortHash(value, length = 16) {
  const text = value ? String(value) : '';
  if (!text) return '—';
  return text.length <= length ? text : `${text.slice(0, length)}…`;
}

function hashBlock(label, hashValue) {
  const value = hashValue ? String(hashValue) : '';
  return h('div', {},
    label ? h('div', { class: 'hash-label' }, label) : null,
    h('div', { class: 'hash-block' },
      h('code', {}, value || '—'),
      value ? copyButton(() => value, { label: '复制哈希', size: 'sm' }) : null,
    ),
  );
}

export { $, adapterTone, approvalStatusBadge, attemptStateBadge, badge, copyButton, emptyState, h, hashBlock, icon, pageSkeleton, setChildren, shortHash, shortId, stateBadge, statusDot };
