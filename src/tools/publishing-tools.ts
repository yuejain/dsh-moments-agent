import { MomentsError } from '../domain/result.js';
import type { MomentsRuntime } from '../runtime.js';
import {
  type ToolDefinitionLike,
  envelopeSchema,
  optionalString,
  renderEnvelope,
  requiredString,
  wrap,
} from './tool-definition.js';

export function publishingTools(runtime: MomentsRuntime): ToolDefinitionLike[] {
  return [
    {
      name: 'moments_request_approval',
      description:
        '为待审批任务创建一次性审批请求。审批与文案、图片清单、可见范围、目标账号绑定；Agent 不能自行批准。',
      parameters: {
        type: 'object',
        properties: { taskId: { type: 'string' } },
        required: ['taskId'],
        additionalProperties: false,
      },
      output: { schema: envelopeSchema, render: renderEnvelope },
      timeoutMs: 60_000,
      execute: wrap(async (args) => {
        const taskId = requiredString(args, 'taskId', 120);
        const result = await runtime.requestApproval(taskId);
        return {
          success: true,
          taskId,
          status: 'READY_FOR_APPROVAL',
          message: result.delivered
            ? '审批请求已发送给所有者，等待明确批准；Agent 无权自行批准'
            : '审批请求已创建，等待所有者在本机管理页或微信命令中批准；Agent 无权自行批准',
          retryable: false,
          data: {
            approvalId: result.approval.approvalId,
            contentHash: result.approval.contentHash,
            assetManifestHash: result.approval.assetManifestHash,
            visibility: result.approval.visibility,
            expiresAt: result.approval.expiresAt,
            ownerId: result.approval.ownerId,
          },
        };
      }, 'moments_request_approval'),
    },
    {
      name: 'moments_get_status',
      description: '读取系统状态、任务队列、待审批、图片任务与账号确认状态。',
      parameters: {
        type: 'object',
        properties: { taskId: { type: 'string' } },
        additionalProperties: false,
      },
      output: { schema: envelopeSchema, render: renderEnvelope },
      execute: wrap(async (args) => {
        const taskId = optionalString(args, 'taskId', 120);
        const status = await runtime.status(taskId);
        return {
          success: true,
          taskId,
          status: status.task?.state,
          message: '状态已读取',
          retryable: false,
          data: status,
        };
      }, 'moments_get_status'),
    },
    {
      name: 'moments_cancel_task',
      description: '取消未发表的发布任务；已点击发表的 UNCERTAIN 任务不可取消，必须先人工核对。',
      parameters: {
        type: 'object',
        properties: {
          taskId: { type: 'string' },
          reason: { type: 'string' },
        },
        required: ['taskId'],
        additionalProperties: false,
      },
      output: { schema: envelopeSchema, render: renderEnvelope },
      execute: wrap(async (args) => {
        const taskId = requiredString(args, 'taskId', 120);
        const reason = optionalString(args, 'reason', 500) ?? 'Agent 请求取消';
        const task = await runtime.cancelTask(taskId, reason, 'agent');
        return {
          success: true,
          taskId,
          status: task.state,
          message: '任务已取消（未发表）',
          retryable: false,
          data: task,
        };
      }, 'moments_cancel_task'),
    },
    {
      name: 'moments_prepare_desktop',
      description:
        '在 Windows 微信中打开朋友圈编辑界面、填入已审批图文并截图，但绝不点击发表。需要审批通过且桌面执行器可用。',
      parameters: {
        type: 'object',
        properties: { taskId: { type: 'string' } },
        required: ['taskId'],
        additionalProperties: false,
      },
      output: { schema: envelopeSchema, render: renderEnvelope },
      timeoutMs: 180_000,
      execute: wrap(async (args) => {
        const taskId = requiredString(args, 'taskId', 120);
        const result = await runtime.prepareDesktop(taskId);
        return {
          success: true,
          taskId,
          status: result.task.state,
          message: result.idempotent ? '任务已准备完成（幂等）' : '图文准备完成，未点击发表',
          retryable: false,
          data: {
            attemptId: result.attempt.attemptId,
            screenshotPath: result.screenshotPath,
            textMatched: result.textMatched,
            imageCount: result.imageCount,
            warnings: result.warnings,
          },
        };
      }, 'moments_prepare_desktop'),
    },
    {
      name: 'moments_publish',
      description:
        '按所有者选择的三级模式发表：仅准备模式拒绝；审批模式需有效审批；免审批模式会准备并发表已审核内容。UNCERTAIN 禁止重发。',
      parameters: {
        type: 'object',
        properties: {
          taskId: { type: 'string' },
          approvalId: { type: 'string', description: '可选的审批 ID；不填则使用该任务已批准的审批' },
        },
        required: ['taskId'],
        additionalProperties: false,
      },
      output: { schema: envelopeSchema, render: renderEnvelope },
      timeoutMs: 240_000,
      execute: wrap(async (args) => {
        const taskId = requiredString(args, 'taskId', 120);
        const approvalId = optionalString(args, 'approvalId', 120);
        const result = await runtime.publish(taskId, approvalId);
        return {
          success: !result.uncertain,
          taskId,
          status: result.task.state,
          message: result.uncertain
            ? '已点击发表但无法确认结果，进入 UNCERTAIN；禁止自动重试，请人工核对朋友圈'
            : result.message,
          errorCode: result.uncertain ? 'UNCERTAIN_REQUIRES_MANUAL_CHECK' : undefined,
          retryable: false,
          data: {
            attemptId: result.attempt.attemptId,
            submitted: result.submitted,
            verified: result.verified,
            uncertain: result.uncertain,
          },
        };
      }, 'moments_publish'),
    },
    {
      name: 'moments_verify',
      description: '核验一次已点击的发布结果；确认成功才把 UNCERTAIN 收敛为 PUBLISHED。',
      parameters: {
        type: 'object',
        properties: { attemptId: { type: 'string' } },
        required: ['attemptId'],
        additionalProperties: false,
      },
      output: { schema: envelopeSchema, render: renderEnvelope },
      timeoutMs: 120_000,
      execute: wrap(async (args) => {
        const attemptId = requiredString(args, 'attemptId', 120);
        const result = await runtime.verify(attemptId);
        return {
          success: result.verification.verified,
          status: result.task.state,
          message: result.verification.verified ? '核验确认已发布' : '暂未核验到发布结果（保持原状态，不自动重试）',
          errorCode: result.verification.verified ? undefined : 'UNCERTAIN_REQUIRES_MANUAL_CHECK',
          retryable: false,
          data: { attemptId, verification: result.verification, taskState: result.task.state },
        };
      }, 'moments_verify'),
    },
    {
      name: 'moments_pause',
      description: '暂停系统：不创建新任务、不执行新的 GUI 发表；已开始但未发表的任务安全停止。',
      parameters: {
        type: 'object',
        properties: { reason: { type: 'string' } },
        additionalProperties: false,
      },
      output: { schema: envelopeSchema, render: renderEnvelope },
      execute: wrap(async (args) => {
        const reason = optionalString(args, 'reason', 300) ?? 'Agent 请求暂停';
        runtime.controlAction('pause', reason, 'owner');
        return { success: true, status: 'PAUSED', message: '已暂停（该操作由所有者意图发起；重新开始需显式恢复）', retryable: false };
      }, 'moments_pause'),
    },
    {
      name: 'moments_resume',
      description: '恢复被暂停的系统；Kill Switch 需要单独解除。',
      parameters: {
        type: 'object',
        properties: { reason: { type: 'string' } },
        additionalProperties: false,
      },
      output: { schema: envelopeSchema, render: renderEnvelope },
      execute: wrap(async (args) => {
        const reason = optionalString(args, 'reason', 300) ?? 'Agent 请求恢复';
        if (runtime.control.killSwitch) {
          throw new MomentsError('KILL_SWITCH_ACTIVE', 'Kill Switch 生效时不能恢复，请先由所有者解除');
        }
        runtime.controlAction('resume', reason, 'owner');
        return { success: true, status: 'RUNNING', message: '已恢复', retryable: false };
      }, 'moments_resume'),
    },
  ];
}
