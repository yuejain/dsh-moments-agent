import { MomentsError, errorToEnvelope, type ToolResultEnvelope } from '../domain/result.js';

export interface ToolRunContextLike {
  readonly callId?: string;
  readonly agent?: { readonly id?: string; };
  readonly signal?: AbortSignal;
}

export interface ToolDefinitionLike {
  readonly name: string;
  readonly description: string;
  readonly parameters: Record<string, unknown>;
  readonly output: {
    readonly schema: Record<string, unknown>;
    render(args: unknown, value: unknown): readonly { type: 'text'; text: string; }[];
  };
  readonly timeoutMs?: number;
  execute(args: unknown, exec: ToolRunContextLike): Promise<unknown>;
}

export const envelopeSchema: Record<string, unknown> = {
  type: 'object',
  properties: {
    success: { type: 'boolean' },
    taskId: { type: 'string' },
    status: { type: 'string' },
    data: {},
    errorCode: { type: 'string' },
    message: { type: 'string' },
    retryable: { type: 'boolean' },
  },
  required: ['success', 'message', 'retryable'],
  additionalProperties: false,
};

export function renderEnvelope(_args: unknown, value: unknown): readonly { type: 'text'; text: string; }[] {
  if (value !== null && typeof value === 'object') {
    const envelope = value as ToolResultEnvelope;
    const summary = [envelope.success ? '✅' : '❌', envelope.message];
    if (envelope.taskId !== undefined) summary.push(`taskId=${envelope.taskId}`);
    if (envelope.status !== undefined) summary.push(`status=${envelope.status}`);
    if (envelope.errorCode !== undefined) summary.push(`errorCode=${envelope.errorCode}`);
    const detail = envelope.data === undefined ? '' : `\n${JSON.stringify(envelope.data, null, 2)}`;
    return [{ type: 'text', text: `${summary.join(' ')}${detail}`.slice(0, 8000) }];
  }
  return [{ type: 'text', text: String(value).slice(0, 4000) }];
}

export function objectArgs(args: unknown): Record<string, unknown> {
  if (args === null || args === undefined) return {};
  if (typeof args !== 'object' || Array.isArray(args)) {
    throw new MomentsError('INVALID_INPUT', '工具参数必须是 JSON 对象');
  }
  return args as Record<string, unknown>;
}

export function requiredString(args: Record<string, unknown>, key: string, maxLength = 500): string {
  const value = args[key];
  if (typeof value !== 'string' || value.trim() === '') {
    throw new MomentsError('INVALID_INPUT', `参数 ${key} 必须是非空字符串`);
  }
  return value.trim().slice(0, maxLength);
}

export function optionalString(args: Record<string, unknown>, key: string, maxLength = 500): string | undefined {
  const value = args[key];
  if (value === undefined || value === null) return undefined;
  if (typeof value !== 'string') throw new MomentsError('INVALID_INPUT', `参数 ${key} 必须是字符串`);
  return value.trim().slice(0, maxLength);
}

export function optionalNumber(args: Record<string, unknown>, key: string, min: number, max: number): number | undefined {
  const value = args[key];
  if (value === undefined || value === null) return undefined;
  if (typeof value !== 'number' || !Number.isFinite(value) || value < min || value > max) {
    throw new MomentsError('INVALID_INPUT', `参数 ${key} 必须是 ${min} 到 ${max} 的数字`);
  }
  return value;
}

export function stringArray(args: Record<string, unknown>, key: string, maxItems = 9): string[] {
  const value = args[key];
  if (!Array.isArray(value) || value.length === 0) throw new MomentsError('INVALID_INPUT', `参数 ${key} 必须是非空数组`);
  if (value.length > maxItems) throw new MomentsError('INVALID_INPUT', `参数 ${key} 最多 ${maxItems} 项`);
  return value.map((item, index) => {
    if (typeof item !== 'string' || item.trim() === '') {
      throw new MomentsError('INVALID_INPUT', `参数 ${key}[${index}] 必须是非空字符串`);
    }
    return item.trim();
  });
}

export function wrap(
  handler: (args: Record<string, unknown>, exec: ToolRunContextLike) => Promise<ToolResultEnvelope<unknown>>,
  toolName: string,
): (rawArgs: unknown, exec: ToolRunContextLike) => Promise<ToolResultEnvelope<unknown>> {
  return async (rawArgs: unknown, exec: ToolRunContextLike): Promise<ToolResultEnvelope<unknown>> => {
    try {
      return await handler(objectArgs(rawArgs), exec);
    } catch (error) {
      if (error instanceof MomentsError) return errorToEnvelope(error);
      const message = error instanceof Error ? error.message : '工具执行失败';
      return errorToEnvelope(new MomentsError('INTERNAL_ERROR', `${toolName} 执行失败：${message}`));
    }
  };
}
