import { readFile } from 'node:fs/promises';
import { completeLocal, localModel, localTextInstalled } from './local-text.js';
import { existsSync } from 'node:fs';
import path from 'node:path';
import { execFile } from 'node:child_process';
import { promisify } from 'node:util';
import type { LlmRequest, LlmResponse } from '../adapters/types.js';
import { MomentsError } from '../domain/result.js';
import type { MomentsStore } from '../storage/store.js';

const services = {
  deepseek: { url: 'https://api.deepseek.com/chat/completions', model: 'deepseek-flash', key: 'DEEPSEEK_API_KEY' },
  gemini: { url: 'https://generativelanguage.googleapis.com/v1beta/openai/chat/completions', model: 'gemini-4-hydrogen', key: 'GEMINI_API_KEY' },
} as const;
type External = keyof typeof services;
type Provider = External | 'dsh' | 'local';
const setting = 'thinking_api_provider';

function provider(value: unknown): Provider {
  if (value === 'deepseek' || value === 'gemini' || value === 'dsh' || value === 'local') return value;
  throw new MomentsError('INVALID_INPUT', '未知的朋友圈思考服务');
}

export class ThinkingApi {
  constructor(private readonly store: Pick<MomentsStore, 'getSetting' | 'setSetting'>,
    private readonly env: Readonly<Record<string, string | undefined>>,
    private readonly timeoutMs: number, private readonly maxTokens: number) {}

  selected(): Provider { return provider(this.store.getSetting(setting) ?? 'dsh'); }

  private model(id: External): string {
    return this.env['DSH_MOMENTS_' + id.toUpperCase() + '_MODEL']?.trim() || services[id].model;
  }

  private keyFile(id: External): string | undefined {
    if (process.platform === 'win32' && process.env.LOCALAPPDATA)
      return path.join(process.env.LOCALAPPDATA, 'DSH-Moments', 'keys', id + '.dpapi');
    return undefined;
  }

  private configured(id: External): boolean {
    const file = this.keyFile(id);
    return !!this.env[services[id].key]?.trim() || !!file && existsSync(file);
  }

  view() {
    const external = (['deepseek', 'gemini'] as const).map(id => ({
      id, model: this.model(id), keyEnv: services[id].key, configured: this.configured(id),
    }));
    return { active: this.selected(), services: [
      ...external, { id: 'local', model: localModel, configured: localTextInstalled() },
    ] };
  }

  async select(value: unknown) {
    const id = provider(value);
    if (id === 'local') {
      if (!localTextInstalled()) throw new MomentsError('LLM_UNAVAILABLE', '请安装本机 Qwen 模型');
    } else if (id !== 'dsh') await this.key(id);
    this.store.setSetting(setting, id);
    return this.view();
  }

  private async key(id: External): Promise<string> {
    const key = this.env[services[id].key]?.trim();
    if (key) return key;
    const file = this.keyFile(id);
    if (file && existsSync(file)) {
      try {
        const blob = await readFile(file);
        const script = "Add-Type -AssemblyName System.Security; $bytes=[Security.Cryptography.ProtectedData]::Unprotect([Convert]::FromBase64String($env:DSH_PROTECTED_KEY),$null,'CurrentUser'); [Console]::Write([Text.Encoding]::UTF8.GetString($bytes))";
        const shell = path.join(process.env.SystemRoot || 'C:/Windows', 'System32/WindowsPowerShell/v1.0/powershell.exe');
        const { stdout } = await promisify(execFile)(shell, ['-NoProfile', '-NonInteractive', '-Command', script],
          { windowsHide: true, timeout: 8000, env: { ...process.env, DSH_PROTECTED_KEY: blob.toString('base64') } });
        if (!stdout.trim()) throw new Error();
        return stdout.trim();
      } catch { throw new MomentsError('LLM_UNAVAILABLE', '当前 Windows 用户无法读取已保存的思考 API 密钥'); }
    }
    throw new MomentsError('LLM_UNAVAILABLE', '请在 DSH 宿主环境配置 ' + services[id].key + ' 并重启 DSH');
  }

  async complete(id: External | 'local', request: LlmRequest): Promise<LlmResponse> {
    if (id === 'local') return completeLocal(request, this.timeoutMs);
    if (!['idea', 'compose'].includes(request.purpose ?? '') || !request.creativePrompt?.trim())
      throw new MomentsError('INVALID_INPUT', '独立 API 需要明确的选题或正文请求');
    const key = await this.key(id);
    const signal = AbortSignal.any([AbortSignal.timeout(this.timeoutMs), ...(request.signal ? [request.signal] : [])]);
    const messages = [{ role: 'user', content: request.creativePrompt }];
    try {
      const response = await fetch(services[id].url, {
        method: 'POST', redirect: 'error', signal,
        headers: { Authorization: 'Bearer ' + key, 'Content-Type': 'application/json' },
        body: JSON.stringify({ model: this.model(id), messages, stream: false, max_tokens: request.maxTokens ?? this.maxTokens,
          ...(id === 'deepseek' ? { thinking: { type: 'enabled' } } : {}) }),
      });
      if (!response.ok) {
        await response.body?.cancel();
        throw new MomentsError('LLM_UNAVAILABLE', response.status === 402 ? id + ' 余额不足，请充值或在设置切换模型' : id + ' 思考接口返回 HTTP ' + response.status,
          { retryable: response.status === 429 || response.status >= 500 });
      }
      const result = await response.json() as { choices?: { message?: { content?: unknown } }[] };
      const text = result?.choices?.[0]?.message?.content;
      if (typeof text !== 'string' || !text.trim()) throw new MomentsError('LLM_INVALID_OUTPUT', id + ' 未返回选题内容');
      return { text, model: this.model(id), provider: id };
    } catch (error) {
      if (error instanceof MomentsError) throw error;
      throw new MomentsError('LLM_UNAVAILABLE', id + (signal.aborted ? ' 思考请求已取消或超时' : ' 思考接口请求失败'));
    }
  }

  async probe(value: unknown, signal: AbortSignal) {
    const id = provider(value);
    if (id === 'dsh') throw new MomentsError('INVALID_INPUT', '请选择独立 API');
    const result = await this.complete(id, { purpose: 'idea', signal,
      creativePrompt: 'Return only the word OK.', messages: [] });
    return { provider: result.provider, model: result.model, responded: true };
  }
}
