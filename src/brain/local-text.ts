import { execFile } from 'node:child_process';
import { existsSync } from 'node:fs';
import { mkdtemp, rmdir, unlink, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { promisify } from 'node:util';
import type { LlmRequest, LlmResponse } from '../adapters/types.js';
import { MomentsError } from '../domain/result.js';
import { extractJsonObject } from '../security/prompt-injection.js';

const root = path.join(process.env.LOCALAPPDATA ?? '', 'DSH-Moments', 'llama');
const binary = path.join(root, 'b13528-cpu', 'llama-completion.exe');
const weights = path.join(root, 'Qwen3-4B-Q4_K_M.gguf');
export const localModel = 'Qwen3-4B-Q4_K_M';

export function localTextInstalled(): boolean {
  return process.platform === 'win32' && path.isAbsolute(root) && existsSync(binary) && existsSync(weights);
}

function localPrompt(request: LlmRequest): string {
  const review = request.purpose === 'review';
  const clean = (s: string) => s.replaceAll('<|', '＜|').replaceAll('|>', '|＞');
  const input = review ? request.messages.map(m => m.content).join('\n') : request.creativePrompt;
  if (!input?.trim() || request.messages.some(m => m.images?.length) ||
      !['idea', 'compose', 'review'].includes(request.purpose ?? '')) {
    throw new MomentsError('INVALID_INPUT', '本地模型仅支持选题、正文和文字审核');
  }
  const system = review && request.system ? '<|im_start|>system\n' + clean(request.system) + '<|im_end|>\n' : '';
  return system + '<|im_start|>user\n' + clean(input) +
    '<|im_end|>\n<|im_start|>assistant\n<think>\n\n</think>\n\n';
}

/** Short-lived, offline inference. Never put draft contents in process arguments or logs. */
export async function completeLocal(request: LlmRequest, timeoutMs: number): Promise<LlmResponse> {
  if (!localTextInstalled()) throw new MomentsError('LLM_UNAVAILABLE', '请先运行 scripts/install-local-text.ps1 安装本地模型');
  const prompt = localPrompt(request);
  const directory = await mkdtemp(path.join(tmpdir(), 'dsh-moments-'));
  const file = path.join(directory, 'input.txt');
  try {
    await writeFile(file, prompt, { flag: 'wx', mode: 0o600 });
    const { stdout } = await promisify(execFile)(binary, [
      '-m', weights, '-f', file, '--no-display-prompt', '--no-conversation', '--no-warmup',
      '--simple-io', '--color', 'off', '--ctx-size', '8192', '-n', '1024', '--no-perf', '--no-escape',
      '--temp', String(request.temperature ?? 0.45),
    ], { windowsHide: true, encoding: 'utf8', timeout: timeoutMs, signal: request.signal, maxBuffer: 512 * 1024 });
    const text = stdout.replace(/\s*\[end of text\]\s*$/, '').trim();
    if (!text) throw new MomentsError('LLM_INVALID_OUTPUT', '本地模型未返回内容');
    if (request.purpose === 'compose') {
      const parsed = extractJsonObject<{ text?: unknown }>(text);
      if (typeof parsed.text !== 'string') throw new MomentsError('LLM_INVALID_OUTPUT', '本地模型未返回正文');
    }
    return { provider: 'local', model: localModel, text };
  } catch (error) {
    if (error instanceof MomentsError) throw error;
    throw new MomentsError('LLM_UNAVAILABLE', request.signal?.aborted ? '本地推理已取消' : '本地推理失败，请检查运行库、模型和超时设置');
  } finally {
    await unlink(file).catch(() => {});
    await rmdir(directory).catch(() => {});
  }
}