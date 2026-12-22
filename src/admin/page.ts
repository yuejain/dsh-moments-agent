import { createHash } from 'node:crypto';

export function escapeHtml(value: string): string {
  return value.replace(/[&<>"']/g, (char) => {
    switch (char) {
      case '&':
        return '&amp;';
      case '<':
        return '&lt;';
      case '>':
        return '&gt;';
      case '"':
        return '&quot;';
      default:
        return '&#39;';
    }
  });
}

export function tokenHint(): string {
  return createHash('sha256').update('dsh-moments-admin-hint').digest('hex').slice(0, 8);
}

export function renderPage(): string {
  return `<!doctype html>
<html lang="zh-CN">
<head>
<meta charset="utf-8">
<meta name="viewport" content="width=device-width, initial-scale=1">
<title>DSH Moments Agent 管理页</title>
<style>
  :root { color-scheme: dark; }
  body { font-family: system-ui, -apple-system, "Segoe UI", sans-serif; margin: 0; background: #0f1115; color: #e8e8ea; }
  header { padding: 16px 24px; border-bottom: 1px solid #262a33; display: flex; gap: 16px; align-items: center; }
  header h1 { font-size: 16px; margin: 0; font-weight: 600; }
  main { padding: 20px 24px; display: grid; gap: 16px; grid-template-columns: repeat(auto-fit, minmax(420px, 1fr)); }
  section { background: #171a21; border: 1px solid #262a33; border-radius: 10px; padding: 14px 16px; }
  h2 { font-size: 14px; margin: 0 0 10px; color: #a9b1c3; font-weight: 600; }
  input, button, textarea { font: inherit; }
  input[type=text], input[type=password] { width: 100%; box-sizing: border-box; padding: 8px 10px; border-radius: 6px; border: 1px solid #333a47; background: #0f1115; color: #e8e8ea; }
  button { padding: 6px 12px; border-radius: 6px; border: 1px solid #3a4250; background: #232834; color: #e8e8ea; cursor: pointer; }
  button:hover { background: #2b3140; }
  button.danger { border-color: #6b2b2b; background: #3a1d1d; }
  button.primary { border-color: #2b4a6b; background: #1d2b3a; }
  pre { white-space: pre-wrap; word-break: break-word; background: #0f1115; border: 1px solid #262a33; border-radius: 8px; padding: 10px; max-height: 340px; overflow: auto; font-size: 12px; }
  .row { display: flex; gap: 8px; flex-wrap: wrap; align-items: center; margin: 8px 0; }
  .muted { color: #8b93a7; font-size: 12px; }
  .ok { color: #63d18f; } .bad { color: #ff7b7b; }
</style>
</head>
<body>
<header>
  <h1>DSH Moments Agent · 本机管理页</h1>
  <span class="muted">只绑定 127.0.0.1；所有写操作需要管理令牌</span>
</header>
<main>
  <section>
    <h2>管理令牌</h2>
    <div class="row">
      <input id="token" type="password" placeholder="粘贴 data/admin-token.txt 中的令牌">
      <button onclick="saveToken()">保存到本标签页</button>
    </div>
    <div class="muted">令牌只保存在本页 localStorage，不会发送到网络以外。提示：${tokenHint()}</div>
  </section>
  <section>
    <h2>系统状态</h2>
    <div class="row">
      <button onclick="load('status')">刷新状态</button>
      <button onclick="post('/api/pause')">暂停</button>
      <button onclick="post('/api/resume')">恢复</button>
      <button class="danger" onclick="post('/api/kill')">Kill Switch</button>
      <button onclick="post('/api/unkill')">解除 Kill Switch</button>
    </div>
    <pre id="status">尚未加载</pre>
  </section>
  <section>
    <h2>待审批</h2>
    <div class="row"><button onclick="loadApprovals()">刷新审批</button></div>
    <pre id="approvals">尚未加载</pre>
    <div class="row">
      <input id="approvalId" type="text" placeholder="审批 ID">
      <button class="primary" onclick="decide('approve')">批准</button>
      <button class="danger" onclick="decide('reject')">拒绝</button>
    </div>
    <div class="muted">批准绑定当前内容快照；批准后文案/图片/可见范围/账号任一变化都会要求重新审批。</div>
  </section>
  <section>
    <h2>任务预览 / 准备</h2>
    <div class="row">
      <input id="taskId" type="text" placeholder="任务 ID">
      <button onclick="preview()">预览</button>
      <button onclick="prepare()">准备（不发表）</button>
      <button class="danger" onclick="cancelTask()">取消</button>
    </div>
    <pre id="preview">尚未加载</pre>
  </section>
  <section>
    <h2>发布与核验</h2>
    <div class="row">
      <input id="publishTaskId" type="text" placeholder="任务 ID">
      <input id="publishApprovalId" type="text" placeholder="审批 ID（可选）">
      <button class="danger" onclick="publish()">发表（需执行器 --allow-publish）</button>
    </div>
    <div class="row">
      <input id="attemptId" type="text" placeholder="发布尝试 ID">
      <button onclick="verify()">核验</button>
      <button onclick="resolveUncertain('PUBLISHED')">人工确认已发布</button>
      <button onclick="resolveUncertain('FAILED')">人工确认未发布</button>
    </div>
    <pre id="publishResult">尚未操作</pre>
  </section>
  <section>
    <h2>社交记忆</h2>
    <div class="row">
      <label class="muted"><input id="chatMemoryEnabled" type="checkbox"> 启用社交记忆</label>
      <label class="muted"><input id="chatMemoryIncludePrivate" type="checkbox"> 包含私聊</label>
      <button onclick="saveChatMemorySettings()">保存设置</button>
      <button class="primary" onclick="syncChatMemory()">立即同步</button>
      <button onclick="loadChatMemory()">刷新</button>
    </div>
    <div class="muted" id="chatMemoryStats">尚未加载</div>
    <pre id="chatMemoryResult">尚未操作</pre>
    <div id="chatMemoryConversations" class="muted">尚未加载</div>
    <div class="muted">只读 WeChatAgent 白名单内的群聊/私聊；人物印象可在此手工修正，聊天原文不会进入提示词或朋友圈。</div>
  </section>
  <section>
    <h2>历史</h2>
    <div class="row"><button onclick="history()">刷新历史</button></div>
    <pre id="history">尚未加载</pre>
  </section>
</main>
<script>
const $ = (id) => document.getElementById(id);
const tok = () => $('token').value || localStorage.getItem('moments-admin-token') || '';
function saveToken(){ localStorage.setItem('moments-admin-token', $('token').value); $('token').value=''; alert('已保存'); }
async function api(path, method='GET', body){
  const headers = { 'X-Moments-Token': localStorage.getItem('moments-admin-token') || ($('token').value || '') };
  if (body !== undefined) headers['Content-Type']='application/json';
  const res = await fetch(path, { method, headers, body: body === undefined ? undefined : JSON.stringify(body) });
  const text = await res.text();
  try { return { status: res.status, data: JSON.parse(text) }; } catch { return { status: res.status, data: text }; }
}
async function post(path, body){
  const r = await api(path, 'POST', body === undefined ? {} : body);
  alert(JSON.stringify(r.data, null, 2));
  load();
}
async function load(which){
  const r = await api('/api/status');
  $('status').textContent = JSON.stringify(r.data, null, 2);
}
async function loadApprovals(){
  const r = await api('/api/approvals');
  $('approvals').textContent = JSON.stringify(r.data, null, 2);
}
async function decide(action){
  const id = $('approvalId').value.trim();
  if (!id) return alert('请填写审批 ID');
  if (!confirm(action === 'approve' ? '确认批准该审批？批准后内容不可再改。' : '确认拒绝该审批？')) return;
  const r = await api('/api/approvals/' + encodeURIComponent(id) + '/' + action, 'POST', {});
  alert(JSON.stringify(r.data, null, 2));
  loadApprovals();
}
async function preview(){
  const id = $('taskId').value.trim();
  if (!id) return alert('请填写任务 ID');
  const r = await api('/api/preview/' + encodeURIComponent(id));
  $('preview').textContent = JSON.stringify(r.data, null, 2);
}
async function prepare(){
  const id = $('taskId').value.trim();
  if (!id) return alert('请填写任务 ID');
  if (!confirm('将打开微信朋友圈编辑窗口并填入图文，但不会点击发表。继续？')) return;
  const r = await api('/api/prepare','POST',{ taskId: id });
  $('preview').textContent = JSON.stringify(r.data, null, 2);
}
async function cancelTask(){
  const id = $('taskId').value.trim();
  if (!id) return alert('请填写任务 ID');
  if (!confirm('确认取消该任务？')) return;
  const r = await api('/api/cancel','POST',{ taskId: id });
  $('preview').textContent = JSON.stringify(r.data, null, 2);
}
async function publish(){
  const taskId = $('publishTaskId').value.trim();
  if (!taskId) return alert('请填写任务 ID');
  if (!confirm('这会尝试真实发表到你的微信朋友圈。仅在已批准且执行器允许发表时成功。继续？')) return;
  const body = { taskId };
  const approvalId = $('publishApprovalId').value.trim();
  if (approvalId) body.approvalId = approvalId;
  const r = await api('/api/publish','POST',body);
  $('publishResult').textContent = JSON.stringify(r.data, null, 2);
}
async function verify(){
  const id = $('attemptId').value.trim();
  if (!id) return alert('请填写尝试 ID');
  const r = await api('/api/attempts/' + encodeURIComponent(id) + '/verify', 'POST', {});
  $('publishResult').textContent = JSON.stringify(r.data, null, 2);
}
async function resolveUncertain(resolution){
  const id = $('attemptId').value.trim();
  if (!id) return alert('请填写尝试 ID');
  const note = prompt('请描述你在微信朋友圈人工核对的结果');
  if (note === null) return;
  const r = await api('/api/uncertain/' + encodeURIComponent(id) + '/resolve','POST',{ resolution, note });
  $('publishResult').textContent = JSON.stringify(r.data, null, 2);
}
async function history(){
  const r = await api('/api/history');
  $('history').textContent = JSON.stringify(r.data, null, 2);
}
let chatMemoryCache = null;
function esc(value){
  return String(value === undefined || value === null ? '' : value).replace(/[&<>"']/g, function(char){
    if (char === '&') return '&amp;';
    if (char === '<') return '&lt;';
    if (char === '>') return '&gt;';
    if (char === '"') return '&quot;';
    return '&#39;';
  });
}
function chatStatusLabel(status){
  if (status === 'owner_edited') return '已人工修正';
  if (status === 'observed') return '已观察';
  return '待观察';
}
async function loadChatMemory(){
  const r = await api('/api/chat-memory');
  if (!r.data || r.data.ok !== true) {
    $('chatMemoryStats').textContent = '';
    $('chatMemoryConversations').textContent = '加载失败：' + JSON.stringify(r.data);
    return;
  }
  chatMemoryCache = r.data.data;
  renderChatMemory();
}
function findChatMember(impressionId){
  if (!chatMemoryCache) return null;
  const conversations = chatMemoryCache.conversations || [];
  for (let i = 0; i < conversations.length; i += 1) {
    const members = conversations[i].members || [];
    for (let j = 0; j < members.length; j += 1) {
      if (members[j].impressionId === impressionId) return members[j];
    }
  }
  return null;
}
function renderChatMemory(){
  const view = chatMemoryCache;
  if (!view) return;
  $('chatMemoryEnabled').checked = view.settings.enabled === true;
  $('chatMemoryIncludePrivate').checked = view.settings.includePrivate === true;
  const stats = view.stats || {};
  $('chatMemoryStats').textContent = '会话 ' + String(stats.conversations || 0)
    + ' 个 · 消息 ' + String(stats.messages || 0)
    + ' 条 · 人物印象 ' + String(stats.members || 0)
    + ' 条 · 最近同步：' + String(stats.lastSyncedAt || '从未同步');
  const container = $('chatMemoryConversations');
  const conversations = view.conversations || [];
  if (conversations.length === 0) {
    container.innerHTML = '<span class="muted">暂无会话数据：开启开关并点击「立即同步」。</span>';
    return;
  }
  const html = [];
  for (let i = 0; i < conversations.length; i += 1) {
    const item = conversations[i] || {};
    const conv = item.conversation || {};
    html.push('<div style="border:1px solid #262a33;border-radius:8px;padding:10px;margin:10px 0;">');
    html.push('<div class="row"><strong>' + esc(conv.displayName || '（无名称）') + '</strong>'
      + '<span class="muted">' + esc(conv.label || '') + ' · '
      + esc(conv.kind === 'group' ? '群聊' : '私聊') + ' · 最近消息：'
      + esc(conv.lastMessageAt || '无')
      + (conv.enabled === false ? ' · 未参与同步（私聊未开启或已停用）' : '')
      + '</span>'
      + '<button class="danger" data-chat-action="purge" data-chat-id="' + esc(conv.conversationKey) + '">清除会话</button>'
      + '</div>');
    const members = item.members || [];
    if (members.length === 0) {
      html.push('<div class="muted">该会话暂无人物印象（证据不足或尚未提炼）。</div>');
    }
    for (let j = 0; j < members.length; j += 1) {
      const member = members[j] || {};
      html.push('<div style="border-top:1px solid #262a33;padding:8px 0;">');
      html.push('<div class="row"><strong>' + esc(member.alias || '（未命名）') + '</strong>'
        + '<span class="muted">本机昵称：' + esc(member.displayName || '未知')
        + ' · 证据 ' + String(member.evidenceCount || 0) + ' 条 · '
        + esc(chatStatusLabel(member.status)) + '</span></div>');
      html.push('<div class="muted">摘要：' + esc(member.summary || '（暂无摘要）') + '</div>');
      html.push('<div class="muted">标签：' + esc((member.traits || []).join('、') || '无')
        + ' · 话题：' + esc((member.topics || []).join('、') || '无')
        + ' · 风格：' + esc(member.style || '无') + '</div>');
      html.push('<div class="row">');
      html.push('<button data-chat-action="edit" data-chat-id="' + esc(member.impressionId)
        + '" data-chat-field="summary">改摘要</button>');
      html.push('<button data-chat-action="edit" data-chat-id="' + esc(member.impressionId)
        + '" data-chat-field="alias">改别名</button>');
      html.push('<button data-chat-action="edit" data-chat-id="' + esc(member.impressionId)
        + '" data-chat-field="traits">改标签</button>');
      html.push('<button data-chat-action="edit" data-chat-id="' + esc(member.impressionId)
        + '" data-chat-field="status">改状态</button>');
      html.push('<button class="danger" data-chat-action="delete" data-chat-id="' + esc(member.impressionId) + '">删除</button>');
      html.push('</div></div>');
    }
    html.push('</div>');
  }
  container.innerHTML = html.join('');
  const actionButtons = container.querySelectorAll('button[data-chat-action]');
  for (let k = 0; k < actionButtons.length; k += 1) {
    const button = actionButtons[k];
    const action = button.getAttribute('data-chat-action');
    const id = button.getAttribute('data-chat-id') || '';
    const field = button.getAttribute('data-chat-field');
    if (action === 'purge') {
      button.addEventListener('click', function(){ purgeChatConversation(id); });
    } else if (action === 'delete') {
      button.addEventListener('click', function(){ deleteChatMember(id); });
    } else if (action === 'edit' && field !== null) {
      button.addEventListener('click', function(){ editChatMember(id, field); });
    }
  }
}
async function saveChatMemorySettings(){
  const body = {
    enabled: $('chatMemoryEnabled').checked,
    includePrivate: $('chatMemoryIncludePrivate').checked,
  };
  const r = await api('/api/chat-memory/settings', 'POST', body);
  $('chatMemoryResult').textContent = JSON.stringify(r.data, null, 2);
  await loadChatMemory();
}
async function syncChatMemory(){
  if (!confirm('立即同步社交记忆？只读取 WeChatAgent 白名单内的会话，不会发送任何微信消息。')) return;
  const r = await api('/api/chat-memory/sync', 'POST', {});
  $('chatMemoryResult').textContent = JSON.stringify(r.data, null, 2);
  await loadChatMemory();
}
async function editChatMember(impressionId, field){
  const member = findChatMember(impressionId);
  const body = {};
  if (field === 'summary') {
    const value = prompt('新的印象摘要（最多 300 字）', member ? member.summary || '' : '');
    if (value === null) return;
    body.summary = value;
  } else if (field === 'alias') {
    const value = prompt('新的匿名别名（1~8 个中文/字母/数字/下划线）', member ? member.alias || '' : '');
    if (value === null) return;
    body.alias = value;
  } else if (field === 'traits') {
    const value = prompt('受控标签，用逗号或顿号分隔（最多 6 个）',
      member ? (member.traits || []).join('、') : '');
    if (value === null) return;
    body.traits = value.split(/[,，、]/).map(function(part){ return part.trim(); })
      .filter(function(part){ return part !== ''; });
  } else if (field === 'status') {
    const value = prompt('状态：new（待观察）/ observed（已观察）/ owner_edited（人工修正）',
      member ? member.status || 'owner_edited' : 'owner_edited');
    if (value === null) return;
    body.status = value.trim();
  } else {
    return;
  }
  const r = await api('/api/chat-memory/members/' + encodeURIComponent(impressionId), 'PATCH', body);
  $('chatMemoryResult').textContent = JSON.stringify(r.data, null, 2);
  await loadChatMemory();
}
async function deleteChatMember(impressionId){
  if (!confirm('确认删除该人物印象？此操作不可撤销。')) return;
  const r = await api('/api/chat-memory/members/' + encodeURIComponent(impressionId), 'DELETE');
  $('chatMemoryResult').textContent = JSON.stringify(r.data, null, 2);
  await loadChatMemory();
}
async function purgeChatConversation(conversationKey){
  if (!confirm('确认清除该会话的全部消息与人物印象？此操作不可撤销。')) return;
  const r = await api('/api/chat-memory/conversations/' + encodeURIComponent(conversationKey), 'DELETE');
  $('chatMemoryResult').textContent = JSON.stringify(r.data, null, 2);
  await loadChatMemory();
}
$('token').value = localStorage.getItem('moments-admin-token') || '';
load();
loadChatMemory();
</script>
</body>
</html>`;
}
