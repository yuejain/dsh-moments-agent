import { $, h, icon } from "./dom.js";
import { describeError, toast } from "./feedback.js";
import { api, request } from "./api.js";
import { openModal } from "./modal.js";
import { state } from "./state.js";
import { stopPolling } from "./router.js";
import { setBanner, setConnection } from "./chrome.js";

function buildMemoryCard() {
  const output = h('div', { class: 'persona-pre' }, '点击刷新查看已保存的记忆。');
  const kind = h('select', { class: 'select', 'aria-label': '记忆类型' },
    ...Object.entries({persona:'人格偏好',material:'授权素材',episodic:'经历与反馈',semantic:'已核实的知识',operational:'运行记录'})
      .map(([value,label]) => h('option', { value }, label)));
  const key = h('input', { class: 'input', placeholder: '记忆名称', 'aria-label': '记忆名称', maxLength: 120 });
  const sharing = h('p', { class: 'field-help' }, '选用「人格与授权素材」的接口可收到最近 6 条授权素材的名称和内容。请只填写愿意分享的内容。');
  sharing.hidden = true;
  kind.onchange = () => { sharing.hidden = kind.value !== 'material'; };
  const value = h('textarea', { class: 'textarea', placeholder: '明确授权保存的观点或偏好', 'aria-label': '记忆内容', rows: 4, maxLength: 2000 });
  const action = (label, fn) => {
    const button = h('button', { type: 'button', class: 'btn btn-outline btn-sm' }, label);
    button.addEventListener('click', async () => {
      button.disabled = true;
      try { await fn(); } catch (error) { toast('操作失败', describeError(error).detail || String(error), 'error'); }
      finally { button.disabled = false; }
    });
    return button;
  };
  const refresh = async () => {
    const memories = await request('/proxy/api/memories');
    output.replaceChildren(...memories.filter((memory) => memory.kind !== 'operational').map((memory) =>
      h('div', { class: 'field' }, h('strong', {}, (memory.kind === 'material' ? '授权素材 · ' : '') + memory.key), h('p', {}, memory.value),
        action('删除这条记忆', async () => {
          await request('/proxy/api/memories/' + encodeURIComponent(memory.memoryId), { method: 'DELETE' });
          await refresh();
        }))));
    if (!output.childElementCount) output.textContent = '暂无内容记忆。';
  };
  const field = (label, control) => h('label', { class: 'field' }, h('span', { class: 'field-label' }, label), control);
  return h('section', { class: 'card' },
    h('div', { class: 'card-head' }, h('h3', { class: 'card-title' }, '长期记忆')),
    h('div', { class: 'card-body' },
      action('刷新', refresh), output, field('记忆类型', kind), sharing, field('记忆名称', key), field('记忆内容', value),
      action('保存记忆', async () => {
        await request('/proxy/api/memories', { method: 'POST', body: { kind: kind.value, key: key.value, value: value.value } });
        await refresh();
      }),
    ));
}

function buildLocalActionsCard() {
  const openDataBtn = h('button', { class: 'btn btn-outline btn-sm', type: 'button' }, icon('folder', 14), '打开数据目录');
  openDataBtn.addEventListener('click', async () => {
    openDataBtn.disabled = true;
    try {
      const result = await api.openData();
      toast('已请求打开数据目录', (result && result.message) || '', 'success');
    } catch (error) {
      const info = describeError(error);
      toast('打开数据目录失败', `${info.detail}${info.code ? `（${info.code}）` : ''}`, 'error');
    } finally {
      openDataBtn.disabled = false;
    }
  });
  const exitBtn = h('button', { class: 'btn btn-danger btn-sm', type: 'button' }, icon('power', 14), '退出客户端');
  exitBtn.addEventListener('click', () => {
    openModal({
      title: '退出本地客户端？',
      subtitle: '退出会停止本地静态服务与代理；浏览器页面会失去连接。DSH 插件与数据库不会受影响。',
      iconName: 'power',
      danger: true,
      confirmText: '确认退出',
      footerNote: '不会停止 DSH 插件管理 API',
      onConfirm: async () => api.shutdown(),
      after: () => {
        state.exited = true;
        stopPolling();
        setConnection('error', '客户端已退出');
        setBanner(null);
        closeAllToasts();
        showExitState();
      },
    });
  });
  return h('section', { class: 'card' },
    h('div', { class: 'card-head' },
      h('div', {}, h('h3', { class: 'card-title' }, icon('terminal'), '本地操作'), h('p', { class: 'card-sub' }, '只影响本机客户端，不改变插件数据')),
    ),
    h('div', { class: 'card-body' },
      h('div', { class: 'local-actions' },
        h('div', { class: 'local-action' },
          h('div', { class: 'control-text' },
            h('div', { class: 'control-name' }, '打开数据目录'),
            h('div', { class: 'control-desc' }, '调用本机文件管理器打开 dataDir，便于查看素材与日志。'),
          ),
          openDataBtn,
        ),
        h('div', { class: 'local-action' },
          h('div', { class: 'control-text' },
            h('div', { class: 'control-name' }, '退出客户端'),
            h('div', { class: 'control-desc' }, '停止本地客户端服务；已打开的页面需要重新启动客户端才能使用。'),
          ),
          exitBtn,
        ),
      ),
    ),
  );
}

function closeAllToasts() {
  const stack = $('#toast-stack');
  if (stack) stack.replaceChildren();
}

function showExitState() {
  const page = $('#page');
  if (!page) return;
  page.replaceChildren(h('div', { class: 'page' },
    h('section', { class: 'card' },
      h('div', { class: 'exit-overlay' },
        h('div', { class: 'exit-icon' }, icon('power', 28)),
        h('h2', {}, '客户端已退出'),
        h('p', {}, '本地客户端服务已停止，可以关闭这个标签页。DSH Moments 插件与数据库仍在运行；需要继续管理时，重新启动客户端即可。'),
        h('div', { style: { display: 'flex', gap: '8px', flexWrap: 'wrap', justifyContent: 'center' } },
          h('span', { class: 'badge badge-muted' }, '本地服务已停止'),
          h('span', { class: 'badge badge-muted' }, '连接状态：不可用'),
        ),
      ),
    ),
  ));
  document.querySelectorAll('.nav-item').forEach((item) => { item.classList.add('disabled'); });
}

export { buildLocalActionsCard, buildMemoryCard };
