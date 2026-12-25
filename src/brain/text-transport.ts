import type { LlmRequest, LlmResponse } from '../adapters/types.js';
import { MomentsError } from '../domain/result.js';
import { providers, suffix, validModel, type External, type Connection } from './text-providers.js';

export type Target = Connection & { id: External; key: string };

type Payload = {
  data?: { id?: string }[];
  choices?: { message?: { content?: string | Part[] } }[];
  content?: Part[];
  output?: { type: string; content?: Part[] }[];
  output_text?: string;
};
type Part = { type: string; text?: string };

function headers({ protocol, key }: Target) {
  const h: Record<string, string> = { 'Content-Type': 'application/json', Accept: 'application/json' };
  if (protocol === 'messages') {
    h['anthropic-version'] = '2023-06-01';
    if (key) h['x-api-key'] = key;
  } else if (key) h.Authorization = 'Bearer ' + key;
  return h;
}

function body(target: Target, prompt: string, tokens: number) {
  const { id, model, protocol } = target;
  // Do not forward host tools, system prompts, conversation history or reasoning.
  const messages = [{ role: 'user', content: prompt }];
  if (protocol === 'responses') return { model, input: messages, max_output_tokens: tokens, stream: false, store: false };
  if (protocol === 'messages') return { model, messages, max_tokens: tokens };
  const limit = /^(?:gpt-5|o[134])/.test(model) ? { max_completion_tokens: tokens } : { max_tokens: tokens };
  return { model, messages, stream: false, ...limit,
    ...(id === 'deepseek' && /^deepseek-(flash|v4-)/.test(model) ? { thinking: { type: 'enabled' } } : {}) };
}

function textParts(parts: Part[] | undefined, type: string) {
  if (!Array.isArray(parts)) return '';
  return parts.filter(p => p?.type === type && typeof p.text === 'string').map(p => p.text).join('');
}

function extract(target: Target, result: Payload) {
  if (target.protocol === 'messages') return textParts(result.content, 'text');
  if (target.protocol === 'responses') {
    if (typeof result.output_text === 'string') return result.output_text;
    if (!Array.isArray(result.output)) return '';
    return result.output.filter(m => m?.type === 'message').map(m => textParts(m.content, 'output_text')).join('\n');
  }
  const content = result.choices?.[0]?.message?.content;
  return typeof content === 'string' ? content : textParts(content, 'text');
}

function httpError(target: Target, code: number, listing: boolean) {
  const message = code === 401 || code === 403 ? '认证失败，请核对 API Key 和模型权限'
    : code === 402 ? '余额不足，请充值或切换模型'
      : code === 429 ? '请求过多或额度不足，请检查用量'
        : listing ? '无法获取模型列表，可以手动填写模型 ID'
          : code === 400 || code === 404 ? '请核对模型 ID、接口地址和协议' : '模型服务请求失败';
  return new MomentsError('LLM_UNAVAILABLE', providers[target.id].name + ' ' + message + '（HTTP ' + code + '）',
    { retryable: code === 429 || code >= 500 });
}

async function send(target: Target, signal: AbortSignal, payload?: object): Promise<Payload> {
  const url = target.baseUrl + (payload ? suffix[target.protocol] : '/models');
  try {
    const response = await fetch(url, {
      method: payload ? 'POST' : 'GET', headers: headers(target), redirect: 'error', signal,
      body: payload ? JSON.stringify(payload) : undefined,
    });
    if (!response.ok) {
      await response.body?.cancel();
      throw httpError(target, response.status, !payload);
    }
    const reader = response.body?.getReader();
    if (!reader) throw new Error();
    const parts: Uint8Array[] = [];
    let bytes = 0;
    for (;;) {
      const { done, value } = await reader.read();
      if (done) break;
      bytes += value.byteLength;
      if (bytes > 8 * 1024 * 1024) {
        await reader.cancel();
        throw new MomentsError('LLM_INVALID_OUTPUT', '模型接口返回数据过大');
      }
      parts.push(value);
    }
    const raw = Buffer.concat(parts).toString('utf8');
    const result = JSON.parse(raw);
    if (!result || typeof result !== 'object' || Array.isArray(result)) throw new Error();
    return result;
  } catch (err) {
    if (err instanceof MomentsError) throw err;
    throw new MomentsError('LLM_UNAVAILABLE', signal.aborted ? '模型请求已取消或超时' :
      '无法读取模型响应，请检查网络、服务地址与协议');
  }
}

export async function listRemoteModels(target: Target, signal: AbortSignal) {
  const result = await send(target, signal);
  const models = Array.isArray(result.data) ? result.data.map(m => m?.id)
    .filter((v): v is string => validModel(v) && (!target.key || !v.includes(target.key))) : [];
  if (!models.length) throw new MomentsError('LLM_INVALID_OUTPUT', '接口未提供模型列表，请手动填写模型 ID');
  return { models: [...new Set(models)].slice(0, 2000) };
}

export async function generateText(target: Target, request: LlmRequest, timeout: number, defaultLimit: number): Promise<LlmResponse> {
  const signal = AbortSignal.any([AbortSignal.timeout(timeout), ...(request.signal ? [request.signal] : [])]);
  const result = await send(target, signal, body(target, request.creativePrompt!, request.maxTokens ?? defaultLimit));
  const text = extract(target, result);
  if (!text.trim() || (target.key.length >= 8 && text.includes(target.key))) {
    throw new MomentsError('LLM_INVALID_OUTPUT', '模型没有返回可用正文，请核对模型与输出上限');
  }
  return { provider: target.id, model: target.model, text };
}
