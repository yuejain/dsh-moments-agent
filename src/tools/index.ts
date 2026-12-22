/**
 * DSH 工具定义。
 *
 * 约束：
 * - 参数使用 JSON Schema 声明，执行前再做严格运行时校验；
 * - 返回统一结果信封（success/taskId/status/data/errorCode/message/retryable）；
 * - 外部副作用工具（prepare/publish）不自动重试；retryable 只描述“调用方可否重新发起一次新的、经过重新校验的请求”；
 * - 不提供任何“批准自己”的工具；审批只能来自所有者命令或本机管理令牌。
 */

import type { MomentsRuntime } from '../runtime.js';
import { contentTools } from './content-tools.js';
import { imageTools } from './image-tools.js';
import { memoryTools } from './memory-tools.js';
import { publishingTools } from './publishing-tools.js';
import { reviewTools } from './review-tools.js';
import type { ToolDefinitionLike } from './tool-definition.js';

export function buildTools(runtime: MomentsRuntime): ToolDefinitionLike[] {
  return [...contentTools(runtime), ...imageTools(runtime), ...reviewTools(runtime), ...publishingTools(runtime), ...memoryTools(runtime)];
}

export type { ToolDefinitionLike, ToolRunContextLike } from './tool-definition.js';
