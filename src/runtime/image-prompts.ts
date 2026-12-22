import { extractJsonObject } from '../security/prompt-injection.js';
import type { RuntimeContext } from './bootstrap.js';

export async function buildImagePrompt(ctx: RuntimeContext, draftText: string, styleProfile?: string): Promise<string> {
  const persona = ctx.api.persona();
  try {
    const response = await ctx.deps.llm.complete({
      system: [
        persona.visualStyle,
        '你是朋友圈配图提示词作者。只输出 JSON：{"prompt":"英文或中文提示词","aspectRatio":"1:1|4:3|3:4|16:9|9:16"}。',
        '禁止生成真实新闻现场、真实人物肖像或误导性对比图；不要求每条都配图。',
      ].join('\n'),
      messages: [
        {
          role: 'user',
          content: `为这段朋友圈正文设计一张配图提示词：\n${draftText.slice(0, 800)}\n风格偏好：${styleProfile ?? '自然、低饱和、留白'}`,
        },
      ],
      temperature: 0.7,
      purpose: 'image-prompt',
    });
    const parsed = extractJsonObject<{ prompt?: unknown; }>(response.text);
    if (typeof parsed.prompt === 'string' && parsed.prompt.trim() !== '') return parsed.prompt.trim().slice(0, 2000);
  } catch (error) {
    ctx.deps.logger.warn('配图提示词生成失败，使用文案摘要作为提示词', {
      error: error instanceof Error ? error.message : 'unknown',
    });
  }
  return `为一条个人朋友圈配图，主题与下列文字相关，自然光、低饱和、留白、真实质感，不出现真实人物肖像：${draftText.slice(0, 300)}`;
}
