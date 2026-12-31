class ApiError extends Error {
  constructor(code, message, { status = 0, kind = 'business' } = {}) {
    super(message);
    this.name = 'ApiError';
    this.code = code;
    this.status = status;
    this.kind = kind;
  }
}

// Share only in-flight reads. Clear on both sides of a write so read-back stays fresh.
const reads = new Map();
function request(path, options = {}) {
  if ((options.method || 'GET') !== 'GET') {
    reads.clear();
    return send(path, options).finally(() => reads.clear());
  }
  if (options.headers) return send(path, options);
  const key = JSON.stringify([path, options.timeout]);
  if (reads.has(key)) return reads.get(key);
  const pending = send(path, options).finally(() => {
    if (reads.get(key) === pending) reads.delete(key);
  });
  reads.set(key, pending);
  return pending;
}

async function send(path, { method = 'GET', body, timeout = 20000, headers = {} } = {}) {
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), timeout);
  let response;
  let raw = '';
  try {
    response = await fetch(path, {
      method,
      cache: 'no-store',
      credentials: 'same-origin',
      headers: {
        Accept: 'application/json',
        ...(body === undefined ? {} : { 'Content-Type': 'application/json' }),
        ...headers,
      },
      body: body === undefined ? undefined : JSON.stringify(body),
      signal: controller.signal,
    });
    raw = await response.text();
  } catch (error) {
    if (error && error.name === 'AbortError') {
      throw new ApiError('TIMEOUT', `请求超时（${Math.round(timeout / 1000)} 秒）：${path}`, { kind: 'timeout' });
    }
    throw new ApiError('NETWORK', '无法连接本地客户端服务，请确认 client/server.py 仍在运行。', { kind: 'network' });
  } finally {
    clearTimeout(timer);
  }

  let payload = null;
  if (raw !== '') {
    try { payload = JSON.parse(raw); } catch { payload = null; }
  }

  if (response.status === 401) {
    throw new ApiError(payload && payload.errorCode ? payload.errorCode : 'AUTH_REQUIRED',
      (payload && payload.message) || '管理令牌缺失或错误（HTTP 401）', { status: 401, kind: 'auth' });
  }
  if (!response.ok) {
    const code = (payload && payload.errorCode) || `HTTP_${response.status}`;
    const kind = code === 'ADMIN_API_UNREACHABLE' ? 'proxy'
      : code === 'TOKEN_MISSING' ? 'auth'
        : response.status >= 500 ? 'server' : 'business';
    throw new ApiError(code, (payload && payload.message) || `请求失败（HTTP ${response.status}）`, { status: response.status, kind });
  }
  if (!payload || payload.ok !== true) {
    throw new ApiError(
      (payload && payload.errorCode) || 'UNEXPECTED_RESPONSE',
      (payload && payload.message) || '后端返回了未预期的响应（ok !== true）',
      { status: response.status, kind: 'business' },
    );
  }
  return payload.data;
}

const api = {
  clientInfo: () => request('/api/client/info', { timeout: 8000 }),
  discovery: (refresh = false) => request('/api/client/discovery' + (refresh ? '?refresh=1' : ''), {timeout:10000}),
  locateControls: () => request('/api/client/locate-controls', {timeout:45000}),
  setInputMode: (mode) => request('/api/client/input-mode', { method: 'POST', headers: { 'X-Requested-With': 'DSHMomentsClient' }, body: { mode } }),
  executorInfo: () => request('/api/client/executor', { timeout: 20000 }),
  connectExecutor: (enabled, baseUrl) => request('/proxy/api/desktop-connection', {
    method: 'POST', body: { enabled, baseUrl }, timeout: 15000 }),
  setPublishMode: (mode, expectedMode) => request('/api/client/publish-mode', { method: 'POST', headers: { 'X-Requested-With': 'DSHMomentsClient' }, body: { mode, expectedMode }, timeout: 12000 }),
  clientConfig: () => request('/api/client/config', { timeout: 8000 }),
  saveClientConfig: (payload) => request('/api/client/config', { method: 'POST', body: payload }),
  setupState: () => request('/api/client/setup-state', { timeout: 8000 }),
  saveSetupState: (payload) => request('/api/client/setup-state', { method: 'POST', body: payload, timeout: 8000 }),
  autoConfigurePreview: () => request('/api/client/auto-configure', { timeout: 30000 }),
  autoConfigure: (payload) => request('/api/client/auto-configure', { method: 'POST', headers: { 'X-Requested-With': 'DSHMomentsClient' }, body: payload, timeout: 60000 }),
  firstRun: (refresh = false) => request('/api/client/first-run' + (refresh ? '?refresh=1' : ''), { timeout: 15000 }),
  openData: () => request('/api/client/open-data', { method: 'POST', headers: { 'X-Requested-With': 'DSHMomentsClient' } }),
  shutdown: () => request('/api/client/shutdown', { method: 'POST', headers: { 'X-Requested-With': 'DSHMomentsClient' }, timeout: 8000 }),

  workspace: () => request('/proxy/api/workspace'),
  health: () => request('/proxy/api/health'),
  status: () => request('/proxy/api/status'),
  tasks: (limit = 100) => request(`/proxy/api/tasks?limit=${encodeURIComponent(limit)}`),
  task: (taskId) => request(`/proxy/api/tasks/${encodeURIComponent(taskId)}`),
  approvals: () => request('/proxy/api/approvals'),
  history: (limit = 20) => request(`/proxy/api/history?limit=${encodeURIComponent(limit)}`),
  persona: () => request('/proxy/api/persona'),
  config: () => request('/proxy/api/config'),
  automation: () => request('/proxy/api/automation'),
  saveAutomation: (payload) => request('/proxy/api/automation', { method: 'POST', body: payload }),
  writingSkills: () => request('/proxy/api/writing-skills'),
  saveWritingSkills: (payload) => request('/proxy/api/writing-skills', {method:'POST',body:payload}),
  preview: (taskId) => request(`/proxy/api/preview/${encodeURIComponent(taskId)}`),

  chatMemory: () => request('/proxy/api/chat-memory', { timeout: 30000 }),
  saveChatMemorySettings: (payload) => request('/proxy/api/chat-memory/settings', { method: 'POST', body: payload }),
  syncChatMemory: () => request('/proxy/api/chat-memory/sync', { method: 'POST', body: {}, timeout: 245000 }),
  updateChatMember: (impressionId, payload) => request(`/proxy/api/chat-memory/members/${encodeURIComponent(impressionId)}`, { method: 'PATCH', body: payload }),
  deleteChatMember: (impressionId) => request(`/proxy/api/chat-memory/members/${encodeURIComponent(impressionId)}`, { method: 'DELETE' }),
  purgeChatConversation: (conversationKey) => request(`/proxy/api/chat-memory/conversations/${encodeURIComponent(conversationKey)}`, { method: 'DELETE' }),

  approve: (approvalId, reason) => request(`/proxy/api/approvals/${encodeURIComponent(approvalId)}/approve`, { method: 'POST', body: { reason: reason || '' } }),
  reject: (approvalId, reason) => request(`/proxy/api/approvals/${encodeURIComponent(approvalId)}/reject`, { method: 'POST', body: { reason: reason || '' } }),

  workflowDraft: (input) => request('/proxy/api/workflow/draft', { method: 'POST', body: input, timeout: 245000 }),
  compose: (taskId, options = {}) => request(`/proxy/api/tasks/${encodeURIComponent(taskId)}/compose`, { method: 'POST', body: options, timeout: 95000 }),
  review: (taskId) => request(`/proxy/api/tasks/${encodeURIComponent(taskId)}/review`, { method: 'POST', body: {}, timeout: 95000 }),
  requestApproval: (taskId) => request(`/proxy/api/tasks/${encodeURIComponent(taskId)}/request-approval`, { method: 'POST', body: {} }),
  prepare: (taskId) => request(`/proxy/api/tasks/${encodeURIComponent(taskId)}/prepare`, { method: 'POST', body: {}, timeout: 155000 }),
  publish: (taskId, approvalId) => request(`/proxy/api/tasks/${encodeURIComponent(taskId)}/publish`, { method: 'POST', body: approvalId ? { approvalId } : {}, timeout: 365000 }),
  cancelTask: (taskId) => request(`/proxy/api/tasks/${encodeURIComponent(taskId)}/cancel`, { method: 'POST', body: {} }),
  verify: (attemptId) => request(`/proxy/api/attempts/${encodeURIComponent(attemptId)}/verify`, { method: 'POST', body: {} }),

  pause: (reason) => request('/proxy/api/pause', { method: 'POST', body: { reason: reason || '客户端暂停' } }),
  resume: (reason) => request('/proxy/api/resume', { method: 'POST', body: { reason: reason || '客户端恢复' } }),
  kill: (reason) => request('/proxy/api/kill', { method: 'POST', body: { reason: reason || '客户端启用 Kill Switch' } }),
  unkill: (reason) => request('/proxy/api/unkill', { method: 'POST', body: { reason: reason || '客户端解除 Kill Switch' } }),
};

export { ApiError, api, request };
