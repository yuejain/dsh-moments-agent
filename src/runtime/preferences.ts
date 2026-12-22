import path from 'node:path';
import type { PersonaDocument } from '../brain/persona.js';
import { WRITING_SKILL_IDS } from '../brain/writing-skills.js';
import { MomentsError } from '../domain/result.js';
import type { MomentsRuntime } from '../runtime.js';
import type { RuntimeContext } from './bootstrap.js';
import { iso } from './policy.js';

export function persona(ctx: RuntimeContext): PersonaDocument {
  ctx.personaCache ??= ctx.personaLoader.load();
  return {
    ...ctx.personaCache,
    soul: ctx.deps.store.getSetting('persona_soul') ?? ctx.personaCache.soul,
    visualStyle: ctx.deps.store.getSetting('persona_visual_style') ?? ctx.personaCache.visualStyle,
  };
}

export function writingSkillsView(ctx: RuntimeContext) {
  const raw = ctx.deps.store.getSetting('writing_skills');
  let enabledIds: string[] = [...WRITING_SKILL_IDS];
  if (raw !== undefined) {
    try {
      const saved = JSON.parse(raw) as unknown;
      enabledIds = Array.isArray(saved) ? saved.filter((id): id is string =>
        typeof id === 'string' && WRITING_SKILL_IDS.includes(id as typeof WRITING_SKILL_IDS[number])) : [];
    } catch { enabledIds = []; }
  }
  return { enabledIds, skills: ctx.writingSkillLibrary.catalog() };
}

export function environmentView(ctx: RuntimeContext) {
  const config = ctx.deps.config;
  return {
    packageRoot: ctx.deps.packageRoot, dataDir: ctx.deps.dataDir,
    adminBaseUrl: `http://127.0.0.1:${config.adminServer.port}`,
    adminTokenFile: config.adminServer.tokenFile === null ? path.join(ctx.deps.dataDir, 'admin-token.txt') : path.resolve(ctx.deps.packageRoot, config.adminServer.tokenFile),
    wechatAgent: {
      readerBaseUrl: config.wechatAgent.readerBaseUrl, hookBaseUrl: config.wechatAgent.hookBaseUrl,
      readerConfigPath: config.wechatAgent.readerConfigPath
    }
  };
}

export function updateWritingSkills(ctx: RuntimeContext, input: Record<string, unknown>): ReturnType<MomentsRuntime['writingSkillsView']> {
  if (Object.keys(input).some(key => key !== 'enabledIds') || !Array.isArray(input.enabledIds) ||
    input.enabledIds.some(id => typeof id !== 'string' || !WRITING_SKILL_IDS.includes(id as typeof WRITING_SKILL_IDS[number]))) {
    throw new MomentsError('INVALID_INPUT', '请选择已安装的表达技能');
  }
  const enabledIds = WRITING_SKILL_IDS.filter(id => (input.enabledIds as string[]).includes(id));
  const catalog = ctx.writingSkillLibrary.catalog();
  if (enabledIds.some(id => !catalog.find(skill => skill.id === id)?.available)) {
    throw new MomentsError('INVALID_INPUT', '所选技能文件缺失，请重新安装完整插件包');
  }
  ctx.deps.store.runInTransaction(() => {
    ctx.deps.store.setSetting('writing_skills', JSON.stringify(enabledIds));
    ctx.deps.store.appendAudit({
      at: iso(ctx), actor: 'owner', action: 'writing_skills_changed', taskId: null,
      previousState: null, nextState: null, reason: '所有者修改表达技能', metadata: { enabledIds }
    });
  });
  return ctx.api.writingSkillsView();
}

export function updatePersona(ctx: RuntimeContext, input: { soul: string; visualStyle: string; }): void {
  if (!input.soul.trim() || !input.visualStyle.trim() || input.soul.length > 32000 || input.visualStyle.length > 16000) {
    throw new MomentsError('INVALID_INPUT', '人格或配图风格为空或过长');
  }
  ctx.deps.store.runInTransaction(() => {
    ctx.deps.store.setSetting('persona_soul', input.soul);
    ctx.deps.store.setSetting('persona_visual_style', input.visualStyle);
    ctx.deps.store.upsertMemory('operational', 'persona_updated', iso(ctx));
  });
}

export function personaView(ctx: RuntimeContext): { soul: string; visualStyle: string; source: string; loadedAt: string; } {
  const persona = ctx.api.persona();
  return { soul: persona.soul, visualStyle: persona.visualStyle, source: persona.source, loadedAt: persona.loadedAt };
}
