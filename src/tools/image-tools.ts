import { MomentsError } from '../domain/result.js';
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

export function imageTools(runtime: MomentsRuntime): ToolDefinitionLike[] {
  return [
    {
      name: 'moments_select_images',
      description: '把已通过审核的图片素材关联到朋友圈任务；不会上传或发布。',
      parameters: {
        type: 'object',
        properties: {
          taskId: { type: 'string' },
          assetIds: { type: 'array', items: { type: 'string' }, minItems: 1, maxItems: 9 },
        },
        required: ['taskId', 'assetIds'],
        additionalProperties: false,
      },
      output: { schema: envelopeSchema, render: renderEnvelope },
      execute: wrap(async (args) => {
        const taskId = requiredString(args, 'taskId', 120);
        const assetIds = stringArray(args, 'assetIds', 9);
        const result = await runtime.selectImages(taskId, assetIds);
        return {
          success: true,
          taskId,
          status: result.task.state,
          message: `已关联 ${result.assets.length} 张已审核图片`,
          retryable: false,
          data: { state: result.task.state, assets: result.assets.map((asset) => ({ assetId: asset.assetId, sha256: asset.sha256 })) },
        };
      }, 'moments_select_images'),
    },
    {
      name: 'moments_generate_image_task',
      description:
        '创建配图任务。默认走人工订阅桥（ChatGPT Plus/Gemini 客户端生成后回传）或本地图片；不会自动调用未授权/付费图像 API。',
      parameters: {
        type: 'object',
        properties: {
          taskId: { type: 'string' },
          prompt: { type: 'string', description: '配图提示词；不填则由模型根据文案生成' },
          operation: { type: 'string', enum: ['generate', 'edit'] },
          maxUsd: { type: 'number', exclusiveMinimum: 0 },
          referenceAssetIds: { type: 'array', items: { type: 'string' }, maxItems: 9 },
          aspectRatio: { type: 'string', description: '1:1 / 4:3 / 3:4 / 16:9 / 9:16' },
          styleProfile: { type: 'string' },
          provider: { type: 'string', description: 'manual-subscription / local-import / local-illustration（山湖、雨夜城市、林间小径） / local-generation / official-api / codex-subscription' },
        },
        required: ['taskId'],
        additionalProperties: false,
      },
      output: { schema: envelopeSchema, render: renderEnvelope },
      timeoutMs: 180_000,
      execute: wrap(async (args) => {
        const taskId = requiredString(args, 'taskId', 120);
        const input: Parameters<MomentsRuntime['generateImageTask']>[0] = { taskId };
        const operation = optionalString(args, 'operation', 20);
        if (operation !== undefined && operation !== 'generate' && operation !== 'edit') throw new MomentsError('INVALID_INPUT', '未知图片操作');
        if (operation !== undefined) input.operation = operation;
        if (args.maxUsd !== undefined) {
          if (typeof args.maxUsd !== 'number') throw new MomentsError('INVALID_INPUT', '图片预算必须是数字');
          input.maxUsd = args.maxUsd;
        }
        if (args.referenceAssetIds !== undefined) input.referenceAssetIds = stringArray(args, 'referenceAssetIds', 9);
        const prompt = optionalString(args, 'prompt', 2000);
        const aspectRatio = optionalString(args, 'aspectRatio', 10);
        const styleProfile = optionalString(args, 'styleProfile', 300);
        const provider = optionalString(args, 'provider', 60);
        if (prompt !== undefined) input.prompt = prompt;
        if (aspectRatio !== undefined) input.aspectRatio = aspectRatio;
        if (styleProfile !== undefined) input.styleProfile = styleProfile;
        if (provider !== undefined) input.provider = provider;
        const result = await runtime.generateImageTask(input);
        if (result.errorCode !== null) {
          return {
            success: false,
            taskId,
            status: result.task.state,
            message: result.message,
            errorCode: 'IMAGE_REVIEW_FAILED',
            retryable: false,
            data: { imageTaskId: result.imageTask.imageTaskId, requiresUserAction: result.requiresUserAction },
          };
        }
        return {
          success: true,
          taskId,
          status: result.task.state,
          message: result.message,
          retryable: false,
          data: {
            imageTaskId: result.imageTask.imageTaskId,
            requiresUserAction: result.requiresUserAction,
            assets: result.assets.map((asset) => ({ assetId: asset.assetId, sha256: asset.sha256 })),
            instruction: result.requiresUserAction
              ? '请用你自己的 ChatGPT Plus/Gemini 客户端生成图片，然后调用 moments_import_image 回传；不会自动抓取会话或调用非公开接口。'
              : undefined,
          },
        };
      }, 'moments_generate_image_task'),
    },
    {
      name: 'moments_import_image',
      description:
        '导入一张已获授权的本地图片（路径必须在 data/imports 或 data/assets 内）或 base64 数据；会校验格式、去重与审核，不自动关联最近收到的任意图片。',
      parameters: {
        type: 'object',
        properties: {
          taskId: { type: 'string', description: '关联的朋友圈任务（可选）' },
          imageTaskId: { type: 'string', description: '关联的配图任务（可选，必须与 taskId 一致）' },
          path: { type: 'string', description: '相对 data 目录的路径' },
          base64: { type: 'string' },
          mime: { type: 'string' },
          license: { type: 'string', description: '使用许可，默认 owner-authorized' },
          source: { type: 'string', enum: ['owner_upload', 'local_import'] },
        },
        additionalProperties: false,
      },
      output: { schema: envelopeSchema, render: renderEnvelope },
      timeoutMs: 120_000,
      execute: wrap(async (args) => {
        const input: {
          taskId?: string;
          imageTaskId?: string;
          path?: string;
          base64?: string;
          mime?: string;
          license?: string;
          source?: 'owner_upload' | 'local_import';
        } = {};
        const taskId = optionalString(args, 'taskId', 120);
        const imageTaskId = optionalString(args, 'imageTaskId', 120);
        const filePath = optionalString(args, 'path', 1000);
        const base64 = optionalString(args, 'base64', 16 * 1024 * 1024);
        const mime = optionalString(args, 'mime', 100);
        const license = optionalString(args, 'license', 200);
        const source = optionalString(args, 'source', 40);
        if (taskId !== undefined) input.taskId = taskId;
        if (imageTaskId !== undefined) input.imageTaskId = imageTaskId;
        if (filePath !== undefined) input.path = filePath;
        if (base64 !== undefined) input.base64 = base64;
        if (mime !== undefined) input.mime = mime;
        if (license !== undefined) input.license = license;
        if (source === 'owner_upload' || source === 'local_import') input.source = source;
        const result = await runtime.importImage(input);
        return {
          success: true,
          taskId: result.task?.taskId,
          status: result.task?.state,
          message: result.duplicate ? '图片已存在（按 SHA-256 去重）并通过审核' : '图片已导入并通过审核',
          retryable: false,
          data: {
            assetId: result.asset.assetId,
            sha256: result.asset.sha256,
            mime: result.asset.mime,
            width: result.asset.width,
            height: result.asset.height,
            duplicate: result.duplicate,
            review: { passed: result.review.passed, flags: result.review.flags, notes: result.review.notes },
          },
        };
      }, 'moments_import_image'),
    },
  ];
}
