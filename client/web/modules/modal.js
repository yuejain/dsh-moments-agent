import { $, h, icon, setChildren } from "./dom.js";
import { session } from "./state.js";
import { renderModalError } from "./feedback.js";

/**
 * 通用 Modal。危险操作必须通过这里二次确认。
 * @param {object} config
 *  title/subtitle/iconName/tone/content/confirmText/cancelText/danger/requireCheckText
 *  onConfirm: async () => result  抛错时 Modal 保持打开并原样展示错误
 *  after: (result) => void        成功关闭后执行
 */
function openModal(config) {
  const root = $('#modal-root');
  if (!root) return null;
  const previousFocus = document.activeElement;
  const titleId = `modal-title-${session.modalSeq += 1}`;
  let busy = false;
  let checked = false;

  const overlay = h('div', { class: 'modal-overlay' });
  const closeBtn = h('button', { class: 'modal-close', type: 'button', 'aria-label': '关闭' }, icon('x', 14));
  const errorSlot = h('div');
  const confirmBtn = h('button', {
    class: `btn ${config.danger ? 'btn-danger' : 'btn-primary'}`,
    type: 'button',
    disabled: Boolean(config.requireCheckText),
  }, config.confirmIcon ? icon(config.confirmIcon, 16) : null, config.confirmText || '确认');
  const cancelBtn = h('button', { class: 'btn btn-ghost', type: 'button' }, config.cancelText || '取消');
  // 自定义底部按钮（例如首次启动引导的「稍后 / 手工教程 / 一键自动配置」）。
  // onClick({ close }) 默认在回调后关闭；返回 false 可保持打开。
  const actionButtons = (Array.isArray(config.actions) ? config.actions : []).map((action) => ({
    action,
    node: h('button', {
      class: action.class || 'btn btn-outline',
      type: 'button',
      disabled: Boolean(action.disabled),
      title: action.title || null,
    }, action.iconName ? icon(action.iconName, 16) : null, action.label || ''),
  }));

  let checkInput = null;
  let checkWrap = null;
  if (config.requireCheckText) {
    checkInput = h('input', { type: 'checkbox', 'aria-label': config.requireCheckText });
    checkWrap = h('label', { class: 'modal-check' }, checkInput, h('span', {}, config.requireCheckText));
    checkInput.addEventListener('change', () => {
      checked = checkInput.checked;
      checkWrap.classList.toggle('checked', checked);
      confirmBtn.disabled = busy || !checked;
    });
  }

  const bodyChildren = [];
  if (Array.isArray(config.content)) bodyChildren.push(...config.content);
  else if (config.content) bodyChildren.push(config.content);
  bodyChildren.push(checkWrap);
  bodyChildren.push(errorSlot);

  const panel = h('div', {
    class: 'modal-panel',
    role: 'dialog',
    'aria-modal': 'true',
    'aria-labelledby': titleId,
  },
    h('div', { class: 'modal-head' },
      h('div', { class: `modal-icon ${config.danger ? 'danger' : config.tone === 'warn' ? 'warn' : ''}` }, icon(config.iconName || 'alert', 18)),
      h('div', { class: 'modal-head-text' },
        h('h2', { class: 'modal-title', id: titleId }, config.title || '确认操作'),
        config.subtitle ? h('p', { class: 'modal-sub' }, config.subtitle) : null,
      ),
      closeBtn,
    ),
    h('div', { class: 'modal-body' }, bodyChildren),
    h('div', { class: 'modal-foot' },
      config.footerNote ? h('span', { class: 'modal-foot-note' }, config.footerNote) : null,
      actionButtons.map((entry) => entry.node),
      config.cancelText === false ? null : cancelBtn,
      config.confirmText === false ? null : confirmBtn,
    ),
  );

  function setBusy(nextBusy) {
    busy = nextBusy;
    confirmBtn.disabled = nextBusy || Boolean(config.requireCheckText && !checked);
    cancelBtn.disabled = nextBusy;
    closeBtn.disabled = nextBusy;
    if (nextBusy) {
      setChildren(confirmBtn, h('span', { class: 'spinner' }), config.confirmText || '确认');
    } else {
      setChildren(confirmBtn, config.confirmIcon ? icon(config.confirmIcon, 16) : null, config.confirmText || '确认');
    }
  }

  let closed = false;
  let confirmed = false;
  function close() {
    if (closed) return;
    closed = true;
    busy = false;
    root.classList.remove('open');
    root.replaceChildren();
    session.activeModal = null;
    if (previousFocus && typeof previousFocus.focus === 'function') {
      try { previousFocus.focus(); } catch { /* 忽略 */ }
    }
    if (!confirmed && typeof config.onCancel === 'function') {
      try { config.onCancel(); } catch (error) { console.error('modal onCancel 回调失败', error); }
    }
    if (typeof config.onClose === 'function') {
      try { config.onClose(); } catch (error) { console.error('modal onClose 回调失败', error); }
    }
  }

  function trapFocus(event) {
    const focusables = Array.from(panel.querySelectorAll('button:not([disabled]), input:not([disabled]), textarea:not([disabled]), select:not([disabled]), a[href]'));
    if (focusables.length === 0) return;
    const first = focusables[0];
    const last = focusables[focusables.length - 1];
    if (event.shiftKey && document.activeElement === first) {
      event.preventDefault();
      last.focus();
    } else if (!event.shiftKey && document.activeElement === last) {
      event.preventDefault();
      first.focus();
    }
  }

  async function handleConfirm() {
    if (busy) return;
    if (config.requireCheckText && !checked) return;
    setBusy(true);
    errorSlot.replaceChildren();
    try {
      const result = config.onConfirm ? await config.onConfirm() : undefined;
      confirmed = true;
      close();
      if (typeof config.after === 'function') {
        try { config.after(result); } catch (error) { console.error('afterModal 回调失败', error); }
      }
    } catch (error) {
      setBusy(false);
      renderModalError(errorSlot, error);
    }
  }

  confirmBtn.addEventListener('click', handleConfirm);
  cancelBtn.addEventListener('click', () => { if (!busy) close(); });
  closeBtn.addEventListener('click', () => { if (!busy) close(); });
  overlay.addEventListener('click', () => { if (!busy) close(); });
  for (const entry of actionButtons) {
    entry.node.addEventListener('click', () => {
      if (busy) return;
      let keepOpen = false;
      try {
        keepOpen = entry.action.onClick && entry.action.onClick({ close, setBusy }) === false;
      } catch (error) {
        console.error('modal action 回调失败', error);
      }
      if (!keepOpen) close();
    });
  }

  session.activeModal = { close: () => { if (!busy) close(); }, isBusy: () => busy, trapFocus };
  root.classList.add('open');
  root.replaceChildren(overlay, panel);
  window.requestAnimationFrame(() => {
    let focusTarget = null;
    if (config.requireCheckText) focusTarget = cancelBtn;
    else {
      focusTarget = panel.querySelector('input, textarea, select')
        || (config.cancelText === false ? null : cancelBtn)
        || (actionButtons[0] && actionButtons[0].node)
        || (config.confirmText === false ? null : confirmBtn);
    }
    if (focusTarget) focusTarget.focus();
  });
  return { close, setBusy };
}

function modalRow(key, valueNode) {
  return h('div', { class: 'modal-row' },
    h('span', { class: 'k' }, key),
    h('span', { class: 'v' }, valueNode),
  );
}

function modalSection(label, ...children) {
  return h('div', { class: 'modal-section' },
    label ? h('p', { class: 'modal-label' }, label) : null,
    ...children,
  );
}

export { modalRow, modalSection, openModal };
