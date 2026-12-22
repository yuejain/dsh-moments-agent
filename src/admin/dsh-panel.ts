import { spawn } from 'node:child_process';
import { randomUUID } from 'node:crypto';
import { existsSync } from 'node:fs';
import { homedir } from 'node:os';
import path from 'node:path';
import type { IncomingMessage, ServerResponse } from 'node:http';
import { setTimeout as delay } from 'node:timers/promises';

const endpoint = '/moments-panel/service';
const local = 'http://127.0.0.1:18770';

export interface PanelCarrier {
  webServer: { register(route: { kind: 'exact'; path: string;
    handler(req: IncomingMessage, res: ServerResponse): Promise<void> }): () => void };
  effect(fn: () => () => void, label: string): unknown;
}
interface Options { packageRoot: string; dataDir: string; adminPort: number; tokenFile: string; desktop: { enabled: boolean; baseUrl: string } }

function localOrigin(req: IncomingMessage): string | null {
  const peer = req.socket.remoteAddress;
  if (!peer || !['127.0.0.1', '::1', '::ffff:127.0.0.1'].includes(peer)) return null;
  const host = req.headers.host;
  const allowed = ['127.0.0.1', 'localhost'].map(name => name + ':' + req.socket.localPort);
  if (!host || !allowed.includes(host)) return null;
  return 'http://' + host;
}

export function installPanel(carrier: PanelCarrier, opts: Options): void {
  const instance = randomUUID();
  const startKey = randomUUID();
  const adminUrl = 'http://127.0.0.1:' + opts.adminPort;
  let pending: Promise<void> | undefined;
  let stopped = false;
  let managedOrigin: string | undefined;

  class PanelTimeout extends Error {}

  async function inspect(origin: string) {
    let response;
    try {
      response = await fetch(local + '/api/client/info', { redirect: 'error', signal: AbortSignal.timeout(5000) });
    } catch (error) {
      if ((error as { cause?: { code?: string } }).cause?.code === 'ECONNREFUSED') return false;
      throw new PanelTimeout('本地页面服务没有响应，请检查端口 18770。');
    }
    const body = response.ok ? await response.json() as { data?: Record<string, unknown> } : null;
    const info = body?.data;
    if (info?.name !== 'DSH Moments Agent 客户端' || info.adminUrl !== adminUrl ||
        typeof info.dataDir !== 'string' || path.resolve(info.dataDir) !== path.resolve(opts.dataDir) ||
        typeof info.tokenFile !== 'string' || path.resolve(info.tokenFile) !== path.resolve(opts.tokenFile)) {
      throw new Error('端口 18770 已被其他服务或另一个 DSH 配置使用。');
    }
    if (info.panelOrigin && info.panelOrigin !== origin) throw new Error('页面服务仍连接到另一个 DSH 窗口。');
    managedOrigin = info.panelId && info.panelOrigin === origin ? origin : undefined;
    return true;
  }

  async function start(origin: string, managementOnly: boolean) {
    if (await inspect(origin)) return;
    if (process.platform !== 'win32') throw new Error('朋友圈桌面服务需要 Windows。');
    const runtimePath = 'runtime/primary-runtime/dependencies/python/python.exe';
    const python = [path.join(path.dirname(process.execPath), 'resources', runtimePath),
      path.join(homedir(), '.dsh/dsh-runtimes/dsh-primary-runtime/dependencies/python/python.exe')].find(existsSync);
    if (!python) throw new Error('找不到 DSH 的 Python 运行时。');
    const args = ['-X', 'utf8', path.join(opts.packageRoot, 'client/server.py'), '--no-browser',
      '--panel-id', instance, '--panel-origin', origin, '--port', '18770', '--admin-url', adminUrl,
      '--data-dir', opts.dataDir, '--token-file', opts.tokenFile];
    if (managementOnly) args.push('--client-only');
    else args.push('--executor-port', new URL(opts.desktop.baseUrl).port || '80');
    const child = spawn(python, args, { cwd: opts.packageRoot, windowsHide: true, stdio: 'ignore' });
    let failed = false;
    child.once('error', () => { failed = true; });
    child.unref();
    const deadline = Date.now() + 120_000;
    while (!stopped && Date.now() < deadline) {
      if (failed || (child.exitCode !== null && child.exitCode !== 0)) throw new Error('页面服务启动失败，请检查 Windows 启动确认及执行器端口。');
      if (await inspect(origin)) return;
      await delay(500);
    }
    throw new Error('等待本地服务启动超时。');
  }

  carrier.effect(() => {
    const dispose = carrier.webServer.register({ kind: 'exact', path: endpoint, async handler(req, res) {
      const reply = (code: number, body: object) => {
        res.writeHead(code, { 'Content-Type': 'application/json; charset=utf-8', 'Cache-Control': 'no-store' });
        res.end(JSON.stringify(body));
      };
      const loopback = localOrigin(req);
      // DSH Desktop validates its renderer and strips Origin when forwarding to the host.
      const desktop = !req.headers.origin && req.headers['x-dsh-moments-desktop'] === '1';
      const origin = desktop ? 'dsh-app://app' : loopback;
      if (!loopback || !origin || req.headers['sec-fetch-site'] === 'cross-site' ||
          (req.headers.origin && req.headers.origin !== origin)) return reply(403, { message: '仅限本机 DSH 面板。' });
      try {
        if (req.method === 'POST') {
          if ((!desktop && req.headers.origin !== origin) || req.headers['x-dsh-moments'] !== startKey)
            return reply(403, { message: '需要从 DSH 面板启动。' });
          // Older clients auto-start management when the plugin connection is disabled.
          // Starting the local service in that state requires an explicit full-mode click.
          const manage = req.headers['x-dsh-management-only'] === '1' ||
            (!opts.desktop.enabled && req.headers['x-dsh-start-executor'] !== '1');
          pending ??= start(origin, manage).finally(() => { pending = undefined; });
          await pending;
        } else if (req.method !== 'GET') return reply(405, { message: '不支持此请求。' });
        const ready = await inspect(origin);
        reply(200, { ready, executor: opts.desktop.enabled, starting: !!pending, startKey });
      } catch (error) {
        reply(503, { message: error instanceof Error ? error.message : '页面服务不可用。', transient: error instanceof PanelTimeout });
      }
    } });
    const pulse = setInterval(() => {
      const origin = managedOrigin;
      if (origin) void inspect(origin).then(async ready => {
        if (ready && managedOrigin === origin) {
          const r = await fetch(local + '/api/client/ping', { signal: AbortSignal.timeout(1500), redirect: 'error' });
          await r.body?.cancel();
        }
      }).catch(() => {});
    }, 20_000);
    pulse.unref();
    return () => { stopped = true; clearInterval(pulse); dispose(); };
  }, 'moments DSH panel');
}
