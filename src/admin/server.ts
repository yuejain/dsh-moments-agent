/**
 * 本机管理页（127.0.0.1 + 专用令牌）。
 *
 * 这不是微信聊天界面：它只服务本机所有者，用于查看状态、预览、批准/拒绝、
 * 暂停/恢复、处理 UNCERTAIN 以及手动触发准备。前端隐藏按钮不构成权限检查，
 * 所有写操作都由后端令牌验证并调用运行时服务。
 */

import { randomBytes, timingSafeEqual } from 'node:crypto';
import { existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import http from 'node:http';
import path from 'node:path';
import type { Logger } from '../adapters/types.js';
import { MomentsError } from '../domain/result.js';
import type { MomentsRuntime } from '../runtime.js';
import { redactSecrets } from '../security/redaction.js';
import { renderPage } from './page.js';
import { sendJson } from './response.js';
import { routeAdminRequest } from './routes.js';

export class AdminServer {
  private server: http.Server | null = null;
  private token = '';

  constructor(private readonly options: AdminServerOptions) { }

  private loadToken(): string {
    const fromEnv = process.env[TOKEN_ENV];
    if (fromEnv !== undefined && fromEnv.trim().length >= 32) return fromEnv.trim();
    const file = this.options.tokenFile;
    try {
      if (existsSync(file)) {
        const value = readFileSync(file, 'utf8').trim();
        if (value.length >= 32) return value;
      }
    } catch {
      // 继续生成新令牌
    }
    const generated = randomBytes(32).toString('hex');
    mkdirSync(path.dirname(file), { recursive: true });
    writeFileSync(file, `${generated}\n`, { encoding: 'utf8', mode: 0o600 });
    try {
      // Windows 上 chmod 作用有限；文件位于用户数据目录，权限由 ACL 控制。
      // eslint-disable-next-line no-bitwise
      const mode = 0o600;
      void mode;
    } catch {
      // 忽略
    }
    this.options.logger.info('已生成本机管理令牌文件（请勿提交到 Git）', { file: path.basename(file) });
    return generated;
  }

  private authorized(request: http.IncomingMessage): boolean {
    const header = request.headers['x-moments-token'];
    const authorization = request.headers.authorization;
    const supplied =
      typeof header === 'string' && header !== ''
        ? header.trim()
        : typeof authorization === 'string' && authorization.startsWith('Bearer ')
          ? authorization.slice(7).trim()
          : '';
    if (supplied === '' || this.token === '') return false;
    const expected = Buffer.from(this.token);
    const actual = Buffer.from(supplied);
    if (expected.length !== actual.length) return false;
    return timingSafeEqual(expected, actual);
  }

  private isLoopback(request: http.IncomingMessage): boolean {
    const address = request.socket.remoteAddress ?? '';
    return address === '127.0.0.1' || address === '::1' || address === '::ffff:127.0.0.1';
  }

  async start(): Promise<void> {
    if (this.options.host !== '127.0.0.1' && this.options.host !== 'localhost') {
      throw new Error('管理页只允许绑定 127.0.0.1');
    }
    this.token = this.loadToken();
    this.server = http.createServer((request, response) => {
      void this.handle(request, response);
    });
    await new Promise<void>((resolve, reject) => {
      this.server!.once('error', reject);
      this.server!.listen(this.options.port, '127.0.0.1', () => resolve());
    });
  }

  async stop(): Promise<void> {
    const server = this.server;
    if (server === null) return;
    this.server = null;
    await new Promise<void>((resolve) => server.close(() => resolve()));
  }

  private async handle(request: http.IncomingMessage, response: http.ServerResponse): Promise<void> {
    try {
      if (!this.isLoopback(request)) {
        sendJson(response, 403, { ok: false, message: '只允许本机访问' });
        return;
      }
      const url = new URL(request.url ?? '/', 'http://127.0.0.1');
      if (request.method === 'GET' && (url.pathname === '/' || url.pathname === '/index.html')) {
        const html = renderPage();
        response.writeHead(200, {
          'Content-Type': 'text/html; charset=utf-8',
          'Content-Length': Buffer.byteLength(html),
          'Cache-Control': 'no-store',
          'Content-Security-Policy': "default-src 'self'; style-src 'unsafe-inline'; script-src 'unsafe-inline'",
          'X-Frame-Options': 'DENY',
        });
        response.end(html);
        return;
      }
      if (!url.pathname.startsWith('/api/')) {
        sendJson(response, 404, { ok: false, message: '未知端点' });
        return;
      }
      if (!this.authorized(request)) {
        sendJson(response, 401, { ok: false, message: '缺少或错误的本机管理令牌' });
        return;
      }
      await routeAdminRequest(request, response, url, this.options.runtime);
    } catch (error) {
      this.options.logger.error('管理页请求失败', {
        error: error instanceof Error ? redactSecrets(error.message) : 'unknown',
      });
      sendJson(response, error instanceof MomentsError ? (error.code === 'NOT_FOUND' ? 404 : 400) : 500,
        {
          ok: false, errorCode: error instanceof MomentsError ? error.code : 'INTERNAL_ERROR',
          message: error instanceof Error ? redactSecrets(error.message) : '内部错误'
        });
    }
  }
}

export interface AdminServerOptions {
  readonly runtime: MomentsRuntime;
  readonly host: string;
  readonly port: number;
  readonly tokenFile: string;
  readonly logger: Logger;
}

const TOKEN_ENV = 'DSH_MOMENTS_ADMIN_TOKEN';

export { escapeHtml } from './page.js';
