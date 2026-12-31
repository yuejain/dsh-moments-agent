import { spawn } from 'node:child_process';
import { AsyncLocalStorage } from 'node:async_hooks';
import path from 'node:path';
import { existsSync } from 'node:fs';
import { readFile } from 'node:fs/promises';
import { MomentsError } from '../domain/result.js';
import { invalid, providers, type Connection, type ContextMode, type External } from './text-providers.js';

const failure = () => new MomentsError('LLM_UNAVAILABLE', '无法使用当前 Windows 用户的密钥存储，请重新输入 API Key 或使用环境变量。');

// Only static instructions go into the command line. The API key is transmitted on private pipes.
function dpapi(action: 'Protect' | 'Unprotect', input: string, binding = ''): Promise<string> {
  if (process.platform !== 'win32') throw failure();
  const script = [
    "$ErrorActionPreference='Stop'",
    'Add-Type -AssemblyName System.Security',
    '$data=[Convert]::FromBase64String([Console]::ReadLine())',
    '$scope=[Convert]::FromBase64String([Console]::ReadLine())',
    'if (!$scope.Length) { $scope=$null }',
    '$result=[Security.Cryptography.ProtectedData]::' + action + '($data,$scope,"CurrentUser")',
    '[Console]::Write([Convert]::ToBase64String($result))',
  ].join(';');
  const exe = path.join(process.env.SystemRoot || 'C:/Windows', 'System32/WindowsPowerShell/v1.0/powershell.exe');
  return new Promise((resolve, reject) => {
    const child = spawn(exe, ['-NoProfile', '-NonInteractive', '-Command', script], {
      windowsHide: true, timeout: 10000, stdio: ['pipe', 'pipe', 'ignore'],
    });
    let output = '';
    child.once('error', () => reject(failure()));
    child.stdin.once('error', () => reject(failure()));
    child.stdout.setEncoding('ascii').on('data', (data: string) => { output += data; });
    child.once('close', code => code === 0 && output.trim() ? resolve(output.trim()) : reject(failure()));
    child.stdin.end(input + '\n' + Buffer.from(binding).toString('base64') + '\n');
  });
}

function scope(id: External, cfg: Connection) {
  return JSON.stringify(['DSH Moments', id, cfg.protocol, cfg.baseUrl]);
}

export function suppliedKey(value: unknown) {
  if (value === undefined || value === '') return '';
  if (typeof value !== 'string' || !/^[!-~]{1,4096}$/.test(value.trim())) return invalid('API Key 含空白或无效字符');
  return value.trim();
}

export function seal(id: External, cfg: Connection, key: string) {
  return dpapi('Protect', Buffer.from(key).toString('base64'), scope(id, cfg));
}

export type Saved = Connection & { sealed?: string; contextMode?: ContextMode };
function legacyPath(id: External) {
  if ((id === 'deepseek' || id === 'gemini') && process.platform === 'win32' && process.env.LOCALAPPDATA) {
    return path.join(process.env.LOCALAPPDATA, 'DSH-Moments', 'keys', id + '.dpapi');
  }
  return '';
}

// The idea and body of one draft can use the same Windows credential. Never
// retain it across jobs, across a replacement, or in a process-wide key cache.
const draftKeys = new AsyncLocalStorage<Map<string, string>>();

export async function withDraftCredentials<T>(create: () => Promise<T>): Promise<T> {
  const keys = new Map<string, string>();
  try { return await draftKeys.run(keys, create); }
  finally { keys.clear(); }
}

export class TextCredentials {
  constructor(private readonly env: Readonly<Record<string, string | undefined>>) {}

  source(id: External, saved: Saved) {
    if (saved.sealed) return 'saved';
    const name = providers[id].keyEnv;
    if (name && this.env[name]?.trim()) return 'environment';
    if (existsSync(legacyPath(id))) return 'legacy';
    return 'none';
  }

  async read(id: External, saved: Saved): Promise<string> {
    const source = this.source(id, saved);
    if (source === 'environment') return suppliedKey(this.env[providers[id].keyEnv]);
    if (source === 'none') return '';
    try {
      const encoded = saved.sealed ?? (await readFile(legacyPath(id))).toString('base64');
      const binding = scope(id, saved);
      const cache = draftKeys.getStore();
      const keyId = binding + (saved.sealed ? '/saved/' : '/legacy/') + encoded;
      const existing = cache?.get(keyId);
      if (existing) {
        cache?.delete(keyId);
        return existing;
      }
      const result = await dpapi('Unprotect', encoded, saved.sealed ? binding : '');
      const key = suppliedKey(Buffer.from(result, 'base64').toString('utf8'));
      if (!key) throw failure();
      cache?.set(keyId, key);
      return key;
    } catch { throw failure(); }
  }
}
