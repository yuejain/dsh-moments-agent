import type { MomentsRuntime } from '../runtime.js';
import {
  type ToolDefinitionLike,
  envelopeSchema,
  optionalString,
  renderEnvelope,
  requiredString,
  stringArray,
  wrap,
} from './tool-definition.js';

export function memoryTools(runtime: MomentsRuntime): ToolDefinitionLike[] {
  return [
    {
      name: 'moments_sync_chat_memory',
      description:
        '同步一次社交记忆：读取所有者聊天范围内允许的群聊/私聊，提炼人物印象。默认关闭时返回 CHAT_MEMORY_DISABLED；不会发送微信消息。',
      parameters: { type: 'object', properties: {}, additionalProperties: false },
      output: { schema: envelopeSchema, render: renderEnvelope },
      timeoutMs: 120_000,
      execute: wrap(async () => {
        const result = await runtime.syncChatMemory();
        return {
          success: true,
          status: 'SYNCED',
          message: `已同步 ${result.conversations} 个会话，新增 ${result.newMessages} 条消息，更新 ${result.impressionsUpdated} 条人物印象`,
          retryable: false,
          data: result,
        };
      }, 'moments_sync_chat_memory'),
    },
    {
      name: 'moments_get_chat_memory',
      description:
        '读取匿名化的社交记忆：会话标签、人物别名、摘要、标签与话题。只读，不含真实昵称、wxid 或聊天原文。',
      parameters: { type: 'object', properties: {}, additionalProperties: false },
      output: { schema: envelopeSchema, render: renderEnvelope },
      execute: wrap(async () => {
        const view = runtime.agentChatMemoryView();
        return {
          success: true,
          message: view.enabled
            ? `已读取 ${view.stats.conversations} 个会话、${view.stats.members} 条人物印象`
            : '社交记忆未启用（chatMemory.enabled=false）',
          retryable: false,
          data: view,
        };
      }, 'moments_get_chat_memory'),
    },
    {
      name: 'moments_update_member_impression',
      description:
        '在已有匿名人物印象上追加/修正观察（摘要、标签、话题、说话风格、别名）。只作用于本地社交记忆，不会发布任何内容。',
      parameters: {
        type: 'object',
        properties: {
          impressionId: { type: 'string' },
          summary: { type: 'string', description: '1~2 句人物印象，最多 300 字' },
          traits: { type: 'array', items: { type: 'string' }, maxItems: 6, description: '受控互动标签，最多 6 个' },
          topics: { type: 'array', items: { type: 'string' }, maxItems: 8, description: '关心的话题，最多 8 个' },
          style: { type: 'string', description: '说话风格，最多 120 字' },
          alias: { type: 'string', description: '提示词中的别名（仅所有者可改；Agent 传了也会被忽略）' },
        },
        required: ['impressionId'],
        additionalProperties: false,
      },
      output: { schema: envelopeSchema, render: renderEnvelope },
      execute: wrap(async (args) => {
        const impressionId = requiredString(args, 'impressionId', 120);
        const patch: Record<string, unknown> = {};
        const summary = optionalString(args, 'summary', 300);
        const style = optionalString(args, 'style', 120);
        if (summary !== undefined) patch.summary = summary;
        if (style !== undefined) patch.style = style;
        if (args.traits !== undefined) patch.traits = stringArray(args, 'traits', 6).map((item) => item.slice(0, 12));
        if (args.topics !== undefined) patch.topics = stringArray(args, 'topics', 8).map((item) => item.slice(0, 16));
        const updated = runtime.updateChatMemberImpression(impressionId, patch, 'agent');
        return {
          success: true,
          message: `已更新人物印象 ${updated.alias}`,
          retryable: false,
          data: {
            impressionId: updated.impressionId,
            alias: updated.alias,
            summary: updated.summary,
            traits: updated.traits,
            topics: updated.topics,
            style: updated.style,
            status: updated.status,
          },
        };
      }, 'moments_update_member_impression'),
    },
  ];
}
