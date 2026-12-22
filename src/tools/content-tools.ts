import type { MomentsRuntime } from '../runtime.js';
import {
  type ToolDefinitionLike,
  envelopeSchema,
  optionalString,
  renderEnvelope,
  requiredString,
  wrap,
} from './tool-definition.js';

export function contentTools(runtime: MomentsRuntime): ToolDefinitionLike[] {
  return [
    {
      name: 'moments_create_idea',
      description: '生成一个朋友圈候选主题。模型可以判断没有值得表达的内容并选择沉默；不会自动发布。',
      parameters: {
        type: 'object',
        properties: {
          topic: { type: 'string', description: '所有者明确指定的主题（可选）；不填则由模型自主选题' },
          sourceType: { type: 'string', description: '来源类型，默认由模型判断' },
          sourceEvidence: { type: 'string', description: '来源依据（事实性主题必须提供）' },
          motivation: { type: 'string', description: '为什么值得表达' },
        },
        additionalProperties: false,
      },
      output: { schema: envelopeSchema, render: renderEnvelope },
      timeoutMs: 120_000,
      execute: wrap(async (args) => {
        const input: { topic?: string; sourceType?: string; sourceEvidence?: string; motivation?: string; } = {};
        const topic = optionalString(args, 'topic', 120);
        const sourceType = optionalString(args, 'sourceType', 40);
        const sourceEvidence = optionalString(args, 'sourceEvidence', 2000);
        const motivation = optionalString(args, 'motivation', 400);
        if (topic !== undefined) input.topic = topic;
        if (sourceType !== undefined) input.sourceType = sourceType;
        if (sourceEvidence !== undefined) input.sourceEvidence = sourceEvidence;
        if (motivation !== undefined) input.motivation = motivation;
        const result = await runtime.createIdea(input);
        if (result.silent || result.task === null) {
          return {
            success: true,
            status: 'SILENT',
            message: `选择沉默：${result.reason}`,
            retryable: false,
            data: { silent: true },
          };
        }
        return {
          success: true,
          taskId: result.task.taskId,
          status: result.task.state,
          message: '已创建候选主题（未发布）',
          retryable: false,
          data: { idea: result.idea, task: result.task },
        };
      }, 'moments_create_idea'),
    },
    {
      name: 'moments_compose_draft',
      description: '基于候选主题创作朋友圈文案草稿；只产生草稿，不审核、不发布。',
      parameters: {
        type: 'object',
        properties: {
          taskId: { type: 'string' },
          tone: { type: 'string', description: '期望语气（可选）' },
          feedback: { type: 'string', description: '需要吸收的所有者反馈（可选）' },
        },
        required: ['taskId'],
        additionalProperties: false,
      },
      output: { schema: envelopeSchema, render: renderEnvelope },
      timeoutMs: 120_000,
      execute: wrap(async (args) => {
        const taskId = requiredString(args, 'taskId', 120);
        const options: { tone?: string; feedback?: string; } = {};
        const tone = optionalString(args, 'tone', 80);
        const feedback = optionalString(args, 'feedback', 1000);
        if (tone !== undefined) options.tone = tone;
        if (feedback !== undefined) options.feedback = feedback;
        const result = await runtime.composeDraft(taskId, options);
        return {
          success: true,
          taskId,
          status: result.task.state,
          message: '草稿已生成，尚未审核或发布',
          retryable: false,
          data: {
            draftText: result.draftText,
            review: {
              passed: result.review.passed,
              flags: result.review.flags,
              notes: result.review.notes,
              llmReviewed: result.review.llmReviewed,
            },
          },
        };
      }, 'moments_compose_draft'),
    },
  ];
}
