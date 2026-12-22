import { h, icon } from "./dom.js";
import { buildErrorCard, describeError, toast } from "./feedback.js";
import { refreshCurrent, saveAndReadBack, settingsEqual } from "./router.js";
import { state } from "./state.js";
import { api } from "./api.js";

function buildWritingSkillsCard(result) {
  const card = h('section', {class:'card',id:'writing-skills-settings'},
    h('div',{class:'card-head'},h('div',{},h('h3',{class:'card-title'},icon('sparkles'),'表达技能 · 去 AI 味'),
      h('p',{class:'card-sub'},'用于后续创作与内容复核，保留事实、人格与发布规则'))));
  if(result.status !== 'fulfilled') {
    card.appendChild(h('div',{class:'card-body'},h('p',{class:'field-help'},'请更新并重载 0.2.7 或更新的插件以读取表达技能。'),
      buildErrorCard(result.reason,{onRetry:()=>refreshCurrent(true)})));
    return card;
  }
  const data=result.value;
  if(!state.writingSkillsDirty || !state.writingSkillsDraft) state.writingSkillsDraft=[...data.enabledIds];
  const enabled=new Set(state.writingSkillsDraft);
  const body=h('div',{class:'card-body'});
  const options=h('div',{class:'writing-skills-options'});
  const message=h('p',{class:'field-help',role:'status'},'已读取服务器保存的技能选择。');
  for(const skill of data.skills) {
    const input=h('input',{type:'checkbox',checked:enabled.has(skill.id),disabled:!skill.available,'aria-label':skill.name});
    input.addEventListener('change',()=>{
      if(input.checked) enabled.add(skill.id);else enabled.delete(skill.id);
      state.writingSkillsDraft=[...enabled];state.writingSkillsDirty=true;message.textContent='技能选择尚未保存。';
    });
    options.appendChild(h('div',{class:'writing-skill-option'},h('label',{class:'schedule-toggle'},input,h('strong',{},skill.name)),
      h('p',{class:'field-help'},skill.description),h('small',{class:'field-help'},skill.available?'已安装 · '+skill.license:'文件缺失，请重新安装完整插件'),
      skill.source.startsWith('https://github.com/')?h('a',{class:'skill-source',href:skill.source,target:'_blank',rel:'noopener noreferrer'},'查看来源'):null));
  }
  const save=h('button',{class:'btn btn-primary',type:'button'},'保存表达技能');
  save.addEventListener('click',async()=>{
    save.disabled=true;
    try {
      const ids=[...enabled];
      await saveAndReadBack(()=>api.saveWritingSkills({enabledIds:ids}),()=>api.writingSkills(),
        saved=>settingsEqual([...saved.enabledIds].sort(),[...ids].sort()));
      state.writingSkillsDirty=false;state.writingSkillsDraft=null;
      toast('表达技能已保存','后续创作即时使用；已有草稿、审批和发表任务不会被改写。','success');
      await refreshCurrent(true);
    } catch(error) {message.textContent=describeError(error).detail||String(error);toast('技能保存失败',message.textContent,'error');}
    finally {save.disabled=false;}
  });
  body.append(options,h('p',{class:'field-help'},'默认启用两项。上游技能用于明确规则内的成稿清理，朋友圈技能补充短文表达约束；不执行仓库脚本，不增加模型调用次数。'),message,save);
  card.appendChild(body);return card;
}

export { buildWritingSkillsCard };
