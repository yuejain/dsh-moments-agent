import type http from 'node:http';
import { describeConfig } from '../config.js';
import { MomentsError } from '../domain/result.js';
import type { MomentsRuntime } from '../runtime.js';
import { ownerChatMemoryView } from './owner-chat-memory.js';
import { readBody, sendJson } from './response.js';

export async function routeAdminRequest(
  request: http.IncomingMessage,
  response: http.ServerResponse,
  url: URL,
  runtime: MomentsRuntime,
): Promise<void> {
  const method = request.method ?? 'GET';
  const pathname = url.pathname;
  if (method === 'POST' && (pathname === '/api/images/generate' || pathname === '/api/images/edit')) {
    const body = await readBody(request);
    if (typeof body.taskId !== 'string') throw new MomentsError('INVALID_INPUT', '缺少正文任务 ID');
    sendJson(response, 200, {
      ok: true, data: await runtime.generateImageTask({
        taskId: body.taskId, prompt: typeof body.prompt === 'string' ? body.prompt : undefined,
        operation: pathname.endsWith('/edit') ? 'edit' : 'generate',
        referenceAssetIds: Array.isArray(body.referenceAssetIds) && body.referenceAssetIds.every((item) => typeof item === 'string') ? body.referenceAssetIds as string[] : [],
        maxUsd: typeof body.maxUsd === 'number' ? body.maxUsd : undefined,
        provider: typeof body.provider === 'string' ? body.provider : undefined,
      })
    }); return;
  }
  if (method === 'POST' && pathname === '/api/images/import') {
    const body = await readBody(request);
    if (typeof body.imageTaskId !== 'string' || typeof body.path !== 'string') {
      throw new MomentsError('INVALID_INPUT', '请提供 imageTaskId 和 data 内的相对路径');
    }
    sendJson(response, 200, { ok: true, data: await runtime.importImage({ imageTaskId: body.imageTaskId, path: body.path }) }); return;
  }
  if (method === 'POST' && pathname === '/api/persona') {
    const body = await readBody(request);
    if (typeof body.soul !== 'string' || typeof body.visualStyle !== 'string') {
      sendJson(response, 400, { ok: false, message: '人格和风格必须为字符串' }); return;
    }
    runtime.updatePersona({ soul: body.soul, visualStyle: body.visualStyle });
    sendJson(response, 200, { ok: true, data: runtime.personaView() }); return;
  }
  if (method === 'GET' && pathname === '/api/publish-mode') {
    sendJson(response, 200, { ok: true, data: runtime.publishModeView() }); return;
  }
  if (method === 'GET' && pathname === '/api/desktop-connection') {
    sendJson(response, 200, { ok: true, data: runtime.desktopConnectionView() }); return;
  }
  if (method === 'POST' && pathname === '/api/desktop-connection') {
    sendJson(response, 200, { ok: true, data: await runtime.updateDesktopConnection(await readBody(request)) }); return;
  }
  if (method === 'GET' && pathname === '/api/thinking-api') {
    sendJson(response, 200, { ok: true, data: runtime.thinking.view() }); return;
  }
  if (method === 'POST' && ['/api/thinking-api', '/api/thinking-api/test', '/api/thinking-api/models',
    '/api/thinking-api/forget'].includes(pathname)) {
    const form = await readBody(request);
    const data = pathname.endsWith('/models') ? await runtime.thinkingModels(form)
      : pathname.endsWith('/test') ? await runtime.probeThinking(form)
        : pathname.endsWith('/forget') ? runtime.thinking.forget(form.provider)
          : await runtime.thinking.select(form);
    sendJson(response, 200, { ok: true, data }); return;
  }
  if (method === 'GET' && pathname === '/api/writing-skills') {
    sendJson(response, 200, { ok: true, data: runtime.writingSkillsView() }); return;
  }
  if (method === 'GET' && pathname === '/api/environment') {
    sendJson(response, 200, { ok: true, data: runtime.environmentView() }); return;
  }
  if (method === 'POST' && pathname === '/api/writing-skills') {
    sendJson(response, 200, { ok: true, data: runtime.updateWritingSkills(await readBody(request)) }); return;
  }
  if (method === 'POST' && pathname === '/api/publish-mode') {
    sendJson(response, 200, { ok: true, data: runtime.updatePublishMode(await readBody(request)) }); return;
  }
  if (method === 'GET' && pathname === '/api/schedule') {
    sendJson(response, 200, { ok: true, data: runtime.scheduleView() }); return;
  }
  if (method === 'GET' && pathname === '/api/automation') {
    sendJson(response, 200, { ok: true, data: runtime.automationView() }); return;
  }
  if (method === 'POST' && pathname === '/api/automation') {
    sendJson(response, 200, { ok: true, data: runtime.updateAutomation(await readBody(request)) }); return;
  }
  if (method === 'POST' && pathname === '/api/schedule') {
    sendJson(response, 200, { ok: true, data: runtime.updateSchedule(await readBody(request)) }); return;
  }
  if (method === 'GET' && pathname === '/api/memories') {
    sendJson(response, 200, { ok: true, data: runtime.listMemories() });
    return;
  }
  if (method === 'POST' && pathname === '/api/memories') {
    const body = await readBody(request);
    if (typeof body.kind !== 'string' || typeof body.key !== 'string' || typeof body.value !== 'string') {
      sendJson(response, 400, { ok: false, message: '请提供 kind、key、value 字符串' }); return;
    }
    sendJson(response, 200, { ok: true, data: runtime.saveMemory({ kind: body.kind, key: body.key, value: body.value }) });
    return;
  }
  if (method === 'DELETE' && /^\/api\/memories\/[^/]+$/.test(pathname)) {
    runtime.deleteMemory(decodeURIComponent(pathname.split('/')[3] as string));
    sendJson(response, 200, { ok: true }); return;
  }
  // 社交记忆：所有者本机查看与手工修正。返回含真实昵称，只允许 127.0.0.1 + 管理令牌，
  // 不提供原始聊天正文读取、批量导出或关闭审计。
  if (method === 'GET' && pathname === '/api/chat-memory') {
    sendJson(response, 200, { ok: true, data: ownerChatMemoryView(runtime) });
    return;
  }
  if (method === 'POST' && pathname === '/api/chat-memory/settings') {
    sendJson(response, 200, { ok: true, data: runtime.updateChatMemorySettings(await readBody(request)) });
    return;
  }
  if (method === 'POST' && pathname === '/api/chat-memory/sync') {
    // body 当前只接受 {}（同步总是立即执行）；读取后忽略，保持请求流可复用连接。
    await readBody(request);
    sendJson(response, 200, { ok: true, data: await runtime.syncChatMemory() });
    return;
  }
  if (method === 'PATCH' && /^\/api\/chat-memory\/members\/[^/]+$/.test(pathname)) {
    const impressionId = decodeURIComponent(pathname.slice('/api/chat-memory/members/'.length));
    sendJson(response, 200, {
      ok: true,
      data: runtime.updateChatMemberImpression(impressionId, await readBody(request), 'owner'),
    });
    return;
  }
  if (method === 'DELETE' && /^\/api\/chat-memory\/members\/[^/]+$/.test(pathname)) {
    const impressionId = decodeURIComponent(pathname.slice('/api/chat-memory/members/'.length));
    runtime.deleteChatMemberImpression(impressionId);
    sendJson(response, 200, { ok: true });
    return;
  }
  if (method === 'DELETE' && /^\/api\/chat-memory\/conversations\/[^/]+$/.test(pathname)) {
    const conversationKey = decodeURIComponent(pathname.slice('/api/chat-memory/conversations/'.length));
    sendJson(response, 200, { ok: true, data: runtime.purgeChatConversation(conversationKey) });
    return;
  }
  if (method === 'GET' && pathname === '/api/workspace') {
    sendJson(response, 200, { ok: true, data: await runtime.workspace() });
    return;
  }
  if (method === 'GET' && pathname === '/api/health') {
    sendJson(response, 200, { ok: true, data: await runtime.health() });
    return;
  }
  if (method === 'GET' && pathname === '/api/status') {
    const taskId = url.searchParams.get('taskId') ?? undefined;
    sendJson(response, 200, { ok: true, data: await runtime.status(taskId) });
    return;
  }
  // 只读：拟人化自动发送的状态（配置、下次可发时间、今日计数、队列、最后错误）。
  // 管理面不提供任何“立即发送/跳过审批”的写接口。
  if (method === 'GET' && pathname === '/api/humanize') {
    sendJson(response, 200, { ok: true, data: runtime.humanizeStatus() });
    return;
  }
  if (method === 'GET' && pathname === '/api/tasks') {
    const limitRaw = Number(url.searchParams.get('limit') ?? '100');
    const limit = Number.isFinite(limitRaw) ? limitRaw : 100;
    sendJson(response, 200, { ok: true, data: await runtime.listTaskSummaries(limit) });
    return;
  }
  if (method === 'GET' && /^\/api\/tasks\/[^/]+$/.test(pathname)) {
    const taskId = decodeURIComponent(pathname.slice('/api/tasks/'.length));
    sendJson(response, 200, { ok: true, data: await runtime.taskDetail(taskId) });
    return;
  }
  if (method === 'GET' && pathname === '/api/persona') {
    sendJson(response, 200, { ok: true, data: runtime.personaView() });
    return;
  }
  if (method === 'GET' && pathname === '/api/config') {
    sendJson(response, 200, { ok: true, data: describeConfig(runtime.getConfig()) });
    return;
  }
  if (method === 'GET' && /^\/api\/assets\/[^/]+\/raw$/.test(pathname)) {
    const assetId = decodeURIComponent(pathname.split('/')[3] as string);
    const asset = await runtime.assetBytes(assetId);
    response.writeHead(200, {
      'Content-Type': asset.mime,
      'Content-Length': asset.bytes.byteLength,
      'Cache-Control': 'no-store',
      'X-Content-Type-Options': 'nosniff',
    });
    response.end(Buffer.from(asset.bytes));
    return;
  }
  if (method === 'POST' && pathname === '/api/workflow/draft') {
    const body = await readBody(request);
    const input: { topic?: string; sourceType?: string; sourceEvidence?: string; motivation?: string; imagePrompt?: string; } = {};
    if (typeof body.imagePrompt === 'string') input.imagePrompt = body.imagePrompt.slice(0, 2000);
    if (typeof body.topic === 'string' && body.topic.trim() !== '') input.topic = body.topic.trim().slice(0, 120);
    if (typeof body.sourceType === 'string' && body.sourceType.trim() !== '') input.sourceType = body.sourceType.trim();
    if (typeof body.sourceEvidence === 'string' && body.sourceEvidence.trim() !== '') {
      input.sourceEvidence = body.sourceEvidence.trim().slice(0, 2000);
    }
    if (typeof body.motivation === 'string' && body.motivation.trim() !== '') input.motivation = body.motivation.trim().slice(0, 400);
    const result = await runtime.generateDraftWorkflow(input);
    sendJson(response, 200, { ok: true, data: result });
    return;
  }
  if (method === 'POST' && /^\/api\/tasks\/[^/]+\/compose$/.test(pathname)) {
    const taskId = decodeURIComponent(pathname.split('/')[3] as string);
    const body = await readBody(request);
    const options: { tone?: string; feedback?: string; } = {};
    if (typeof body.tone === 'string') options.tone = body.tone.slice(0, 80);
    if (typeof body.feedback === 'string') options.feedback = body.feedback.slice(0, 1000);
    sendJson(response, 200, { ok: true, data: await runtime.composeAndReview(taskId, options) });
    return;
  }
  if (method === 'POST' && /^\/api\/tasks\/[^/]+\/review$/.test(pathname)) {
    const taskId = decodeURIComponent(pathname.split('/')[3] as string);
    sendJson(response, 200, { ok: true, data: await runtime.reviewTask(taskId) });
    return;
  }
  if (method === 'POST' && /^\/api\/tasks\/[^/]+\/request-approval$/.test(pathname)) {
    const taskId = decodeURIComponent(pathname.split('/')[3] as string);
    sendJson(response, 200, { ok: true, data: await runtime.requestApproval(taskId) });
    return;
  }
  if (method === 'POST' && /^\/api\/tasks\/[^/]+\/prepare$/.test(pathname)) {
    const taskId = decodeURIComponent(pathname.split('/')[3] as string);
    sendJson(response, 200, { ok: true, data: await runtime.prepareDesktop(taskId) });
    return;
  }
  if (method === 'POST' && /^\/api\/tasks\/[^/]+\/publish$/.test(pathname)) {
    const taskId = decodeURIComponent(pathname.split('/')[3] as string);
    const body = await readBody(request);
    const approvalId = typeof body.approvalId === 'string' ? body.approvalId : undefined;
    sendJson(response, 200, { ok: true, data: await runtime.publish(taskId, approvalId) });
    return;
  }
  if (method === 'POST' && /^\/api\/tasks\/[^/]+\/cancel$/.test(pathname)) {
    const taskId = decodeURIComponent(pathname.split('/')[3] as string);
    const task = await runtime.cancelTask(taskId, '所有者从客户端取消', 'owner');
    sendJson(response, 200, { ok: true, data: task });
    return;
  }
  if (method === 'GET' && pathname.startsWith('/api/preview/')) {
    const taskId = decodeURIComponent(pathname.slice('/api/preview/'.length));
    sendJson(response, 200, { ok: true, data: await runtime.preview(taskId) });
    return;
  }
  if (method === 'GET' && pathname === '/api/approvals') {
    const status = await runtime.status();
    sendJson(response, 200, { ok: true, data: status.pendingApprovals });
    return;
  }
  if (method === 'GET' && pathname === '/api/history') {
    const limit = Number(url.searchParams.get('limit') ?? '20');
    sendJson(response, 200, { ok: true, data: await runtime.history(Number.isFinite(limit) ? limit : 20) });
    return;
  }
  if (method === 'POST' && /^\/api\/approvals\/[^/]+\/(approve|reject)$/.test(pathname)) {
    const match = /^\/api\/approvals\/([^/]+)\/(approve|reject)$/.exec(pathname);
    if (match === null) return;
    const approvalId = decodeURIComponent(match[1] as string);
    const action = match[2] === 'approve' ? 'approve' : 'reject';
    const body = await readBody(request);
    const reason = typeof body.reason === 'string' ? body.reason.slice(0, 300) : undefined;
    const approval = runtime.decideApproval(approvalId, action, 'manual_admin', reason);
    sendJson(response, 200, { ok: true, data: approval });
    return;
  }
  if (method === 'POST' && (pathname === '/api/pause' || pathname === '/api/resume')) {
    const body = await readBody(request);
    const reason = typeof body.reason === 'string' ? body.reason.slice(0, 300) : '管理页操作';
    runtime.controlAction(pathname === '/api/pause' ? 'pause' : 'resume', reason, 'owner');
    sendJson(response, 200, { ok: true, data: { paused: runtime.control.paused } });
    return;
  }
  if (method === 'POST' && (pathname === '/api/kill' || pathname === '/api/unkill')) {
    const body = await readBody(request);
    const reason = typeof body.reason === 'string' ? body.reason.slice(0, 300) : '管理页操作';
    runtime.controlAction(pathname === '/api/kill' ? 'kill' : 'unkill', reason, 'owner');
    sendJson(response, 200, { ok: true, data: { killSwitch: runtime.control.killSwitch } });
    return;
  }
  if (method === 'POST' && pathname === '/api/prepare') {
    const body = await readBody(request);
    const taskId = typeof body.taskId === 'string' ? body.taskId : '';
    if (taskId === '') throw new Error('缺少 taskId');
    const result = await runtime.prepareDesktop(taskId);
    sendJson(response, 200, { ok: true, data: result });
    return;
  }
  if (method === 'POST' && pathname === '/api/publish') {
    const body = await readBody(request);
    const taskId = typeof body.taskId === 'string' ? body.taskId : '';
    const approvalId = typeof body.approvalId === 'string' ? body.approvalId : undefined;
    if (taskId === '') throw new Error('缺少 taskId');
    const result = await runtime.publish(taskId, approvalId);
    sendJson(response, 200, { ok: true, data: result });
    return;
  }
  if (method === 'POST' && pathname === '/api/cancel') {
    const body = await readBody(request);
    const taskId = typeof body.taskId === 'string' ? body.taskId : '';
    if (taskId === '') throw new Error('缺少 taskId');
    const task = await runtime.cancelTask(taskId, '所有者从管理页取消', 'owner');
    sendJson(response, 200, { ok: true, data: task });
    return;
  }
  if (method === 'POST' && /^\/api\/attempts\/[^/]+\/verify$/.test(pathname)) {
    const attemptId = decodeURIComponent(pathname.split('/')[3] as string);
    sendJson(response, 200, { ok: true, data: await runtime.verify(attemptId) });
    return;
  }
  if (method === 'POST' && /^\/api\/uncertain\/[^/]+\/resolve$/.test(pathname)) {
    const attemptId = decodeURIComponent(pathname.split('/')[3] as string);
    const body = await readBody(request);
    if (body.resolution !== 'PUBLISHED' && body.resolution !== 'FAILED') {
      throw new Error('resolution 必须是 PUBLISHED 或 FAILED');
    }
    const note = typeof body.note === 'string' ? body.note.slice(0, 500) : '所有者人工核对朋友圈';
    const result = runtime.resolveUncertain(attemptId, body.resolution, note);
    sendJson(response, 200, { ok: true, data: result });
    return;
  }
  sendJson(response, 404, { ok: false, message: '未知端点或方法' });
}
