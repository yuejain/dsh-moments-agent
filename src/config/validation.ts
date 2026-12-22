import { MomentsError } from '../domain/result.js';

export function asRecord(value: unknown, path: string): Record<string, unknown> {
  if (value === null || typeof value !== 'object' || Array.isArray(value)) {
    throw invalid(`${path} 必须是对象`);
  }
  return value as Record<string, unknown>;
}

export function invalid(message: string): MomentsError {
  return new MomentsError('INVALID_INPUT', message);
}

export function bool(value: unknown, fallback: boolean, path: string): boolean {
  if (value === undefined) return fallback;
  if (typeof value !== 'boolean') throw invalid(`${path} 必须是布尔值`);
  return value;
}

export function num(value: unknown, fallback: number, path: string, min: number, max: number): number {
  if (value === undefined) return fallback;
  if (typeof value !== 'number' || !Number.isFinite(value)) throw invalid(`${path} 必须是数字`);
  if (value < min || value > max) throw invalid(`${path} 必须在 ${min} 到 ${max} 之间`);
  return value;
}

export function int(value: unknown, fallback: number, path: string, min: number, max: number): number {
  const parsed = num(value, fallback, path, min, max);
  if (!Number.isInteger(parsed)) throw invalid(`${path} 必须是整数`);
  return parsed;
}

export function secondsPair(
  value: unknown,
  fallback: readonly [number, number],
  path: string,
  min: number,
  max: number,
): readonly [number, number] {
  if (value === undefined) return fallback;
  if (!Array.isArray(value) || value.length !== 2) {
    throw invalid(`${path} 必须是 [最小秒数, 最大秒数] 两个整数`);
  }
  const low = int(value[0], fallback[0], `${path}[0]`, min, max);
  const high = int(value[1], fallback[1], `${path}[1]`, min, max);
  if (low > high) throw invalid(`${path}[0] 不能大于 ${path}[1]`);
  return [low, high];
}

/** 兼容 snake_case 与 camelCase：现有配置风格是 camelCase，但允许 owner 直接粘贴示例。 */
export function field(record: Record<string, unknown>, camel: string, snake: string): unknown {
  return record[camel] !== undefined ? record[camel] : record[snake];
}

export function text(
  value: unknown,
  fallback: string,
  path: string,
  options: { allowEmpty?: boolean; maxLength?: number; } = {},
): string {
  if (value === undefined) return fallback;
  if (typeof value !== 'string') throw invalid(`${path} 必须是字符串`);
  const trimmed = value.trim();
  if (!options.allowEmpty && trimmed === '') throw invalid(`${path} 不能为空`);
  if (options.maxLength !== undefined && trimmed.length > options.maxLength) {
    throw invalid(`${path} 过长（最多 ${options.maxLength} 字符）`);
  }
  return trimmed;
}

/** 校验本机回环 HTTP 地址，防止 SSRF 与令牌外泄。 */
export function assertLoopbackHttpUrl(value: string, path: string): string {
  let url: URL;
  try {
    url = new URL(value);
  } catch {
    throw invalid(`${path} 不是合法 URL`);
  }
  if (url.protocol !== 'http:') throw invalid(`${path} 只允许 http 协议`);
  if (!['127.0.0.1', 'localhost', '[::1]'].includes(url.hostname)) {
    throw invalid(`${path} 只允许本机回环地址（127.0.0.1 / localhost）`);
  }
  if (url.username || url.password) throw invalid(`${path} 不允许内嵌用户名或密码`);
  if (url.pathname !== '/' || url.search || url.hash) {
    throw invalid(`${path} 不允许包含路径、查询串或片段`);
  }
  return value.replace(/\/$/, '');
}

export function timeOfDay(value: unknown, fallback: string, path: string): string {
  const raw = text(value, fallback, path);
  if (!/^([01]\d|2[0-3]):[0-5]\d$/.test(raw)) throw invalid(`${path} 必须是 HH:mm 格式`);
  return raw;
}

/** 活跃时段区间：起止不能相同（避免“全天活跃”被误配置）。 */
export function hoursPair(value: unknown, fallback: readonly [string, string], path: string): readonly [string, string] {
  if (value === undefined) return fallback;
  if (!Array.isArray(value) || value.length !== 2) {
    throw invalid(`${path} 必须是 [开始 HH:mm, 结束 HH:mm] 两个字符串`);
  }
  const start = timeOfDay(value[0], fallback[0], `${path}[0]`);
  const end = timeOfDay(value[1], fallback[1], `${path}[1]`);
  if (start === end) {
    throw invalid(`${path} 起止时间不能相同；如需全天活跃请配置 00:00–23:59`);
  }
  return [start, end];
}

export function enumValue<T extends string>(value: unknown, fallback: T, path: string, allowed: readonly T[]): T {
  if (value === undefined) return fallback;
  if (typeof value !== 'string' || !(allowed as readonly string[]).includes(value)) {
    throw invalid(`${path} 必须是以下之一：${allowed.join(', ')}`);
  }
  return value as T;
}
