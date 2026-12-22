import { state } from "./state.js";
import { h, icon } from "./dom.js";
import { buildErrorCard, describeError, toast } from "./feedback.js";
import { ApiError, api, request } from "./api.js";
import { refreshCurrent, saveAndReadBack } from "./router.js";
import { fmtDateTime } from "./format.js";

function buildPersonaCard(personaResult) {
  const persona = state.persona;
  if (personaResult.status === 'rejected' || !persona) {
    return h('section', { class: 'card' },
      h('div', { class: 'card-head' }, h('div', {}, h('h3', { class: 'card-title' }, icon('sparkles'), '人格预览（只读）'))),
      h('div', { class: 'card-body' }, buildErrorCard(personaResult.reason || new ApiError('PERSONA_UNAVAILABLE', '人格文件不可读取', { kind: 'business' }), {
        onRetry: () => refreshCurrent(true),
      })),
    );
  }
  const soulPre = h('textarea', { class: 'persona-pre', rows: 16, 'aria-label': '人格设定' });
  if (!state.personaDirty || !state.personaDraft) state.personaDraft = { soul: persona.soul || '', visualStyle: persona.visualStyle || '' };
  soulPre.value = state.personaDraft.soul;
  const visualPre = h('textarea', { class: 'persona-pre', rows: 10, 'aria-label': '配图风格' });
  visualPre.value = state.personaDraft.visualStyle;
  soulPre.addEventListener('input', () => { state.personaDraft.soul = soulPre.value; state.personaDirty = true; });
  visualPre.addEventListener('input', () => { state.personaDraft.visualStyle = visualPre.value; state.personaDirty = true; });
  const save = h('button', { class: 'btn btn-primary', type: 'button' }, '保存人格与配图风格');
  save.addEventListener('click', async () => {
    save.disabled = true;
    try {
      const payload = { soul: soulPre.value, visualStyle: visualPre.value };
      const {saved} = await saveAndReadBack(
        () => request('/proxy/api/persona', { method:'POST', body:payload }), () => api.persona(),
        value => value.soul === payload.soul && value.visualStyle === payload.visualStyle);
      state.persona = saved; state.personaDraft = null; state.personaDirty = false;
      toast('已保存', '后续创作使用新设定，既有审批内容保持原样', 'success');
      await refreshCurrent(true);
    } catch (error) { toast('保存失败', describeError(error).detail, 'error'); }
    finally { save.disabled = false; }
  });
  const soulChevron = icon('chevron', 14);
  soulChevron.classList.add('chev');
  const visualChevron = icon('chevron', 14);
  visualChevron.classList.add('chev');
  return h('section', { class: 'card' },
    h('div', { class: 'card-head' },
      h('div', {}, h('h3', { class: 'card-title' }, icon('sparkles'), '人格与配图风格'), h('p', { class: 'card-sub' }, '设置创作风格')),
    ),
    h('div', { class: 'card-body' },
      h('div', { class: 'persona-meta' },
        h('span', {}, `来源 ${persona.source || '—'}`),
        h('span', {}, `加载于 ${fmtDateTime(persona.loadedAt)}`),
      ),
      h('details', { class: 'persona' },
        h('summary', {}, icon('spark', 14), 'SOUL · 表达设定', soulChevron),
        soulPre,
      ),
      h('details', { class: 'persona' },
        h('summary', {}, icon('image', 14), '视觉风格 · 配图审美与边界', visualChevron),
        visualPre,
      ),
      h('div', { class: 'notice' }, icon('lock', 15),
        h('span', {}, '这些设定会作为模型创作上下文。请勿填写凭据或私人聊天记录；发表流程遵循当前选定的三级模式。'),
      ),
      save,
    ),
  );
}

export { buildPersonaCard };
