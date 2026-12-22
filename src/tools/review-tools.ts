import type { MomentsRuntime } from '../runtime.js';
import {
  type ToolDefinitionLike,
  envelopeSchema,
  optionalNumber,
  renderEnvelope,
  requiredString,
  wrap,
} from './tool-definition.js';

export function reviewTools(runtime: MomentsRuntime): ToolDefinitionLike[] {
  return [
    {
      name: 'moments_review_draft',
      description: '审核当前草稿（隐私、重复、来源、模型复核）；通过后进入待审批，未通过退回修改。',
      parameters: {
        type: 'object',
        properties: { taskId: { type: 'string' } },
        required: ['taskId'],
        additionalProperties: false,
      },
      output: { schema: envelopeSchema, render: renderEnvelope },
      timeoutMs: 120_000,
      execute: wrap(async (args) => {
        const taskId = requiredString(args, 'taskId', 120);
        const result = await runtime.reviewDraft(taskId);
        return {
          success: result.passed,
          taskId,
          status: result.task.state,
          message: result.passed ? '审核通过，等待所有者审批' : `审核未通过：${result.notes[0] ?? '未知原因'}`,
          ...(result.passed ? {} : { errorCode: 'POLICY_DENIED' as const }),
          retryable: false,
          data: { flags: result.flags, notes: result.notes },
        };
      }, 'moments_review_draft'),
    },
    {
      name: 'moments_get_history',
      description: '读取已发布记录与近期候选主题，用于去重与长期记忆。',
      parameters: {
        type: 'object',
        properties: { limit: { type: 'number', minimum: 1, maximum: 50 } },
        additionalProperties: false,
      },
      output: { schema: envelopeSchema, render: renderEnvelope },
      execute: wrap(async (args) => {
        const limit = optionalNumber(args, 'limit', 1, 50) ?? 10;
        const history = await runtime.history(limit);
        return {
          success: true,
          message: `已读取 ${history.published.length} 条发布记录、${history.ideas.length} 条候选主题`,
          retryable: false,
          data: history,
        };
      }, 'moments_get_history'),
    },
    {
      name: 'moments_preview',
      description: '生成待发布图文预览包（正文、图片、可见范围、内容哈希、审批状态）；不发送、不发表。',
      parameters: {
        type: 'object',
        properties: { taskId: { type: 'string' } },
        required: ['taskId'],
        additionalProperties: false,
      },
      output: { schema: envelopeSchema, render: renderEnvelope },
      execute: wrap(async (args) => {
        const taskId = requiredString(args, 'taskId', 120);
        const preview = await runtime.preview(taskId);
        return {
          success: true,
          taskId,
          status: preview.state,
          message: '预览包已生成（未发布）',
          retryable: false,
          data: preview,
        };
      }, 'moments_preview'),
    },
  ];
}
