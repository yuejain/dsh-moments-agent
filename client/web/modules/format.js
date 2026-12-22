import { ACTOR_ZH, CHANNEL_ZH, PUBLISH_MODE_ZH, SOURCE_TYPE_ZH, TASK_GROUPS, VISIBILITY_ZH } from "./labels.js";
import { h } from "./dom.js";
import { state } from "./state.js";

const pad2 = (value) => String(value).padStart(2, '0');

function toDate(value) {
  if (!value) return null;
  const date = new Date(value);
  return Number.isNaN(date.getTime()) ? null : date;
}

function fmtDateTime(value) {
  const date = toDate(value);
  if (!date) return '—';
  return `${date.getFullYear()}-${pad2(date.getMonth() + 1)}-${pad2(date.getDate())} ${pad2(date.getHours())}:${pad2(date.getMinutes())}`;
}

function fmtClock(value) {
  const date = toDate(value);
  if (!date) return '—';
  return `${pad2(date.getHours())}:${pad2(date.getMinutes())}:${pad2(date.getSeconds())}`;
}

function fmtRelative(value) {
  const date = toDate(value);
  if (!date) return '—';
  const diff = Date.now() - date.getTime();
  const seconds = Math.floor(diff / 1000);
  if (seconds < 0) return '刚刚';
  if (seconds < 60) return '刚刚';
  if (seconds < 3600) return `${Math.floor(seconds / 60)} 分钟前`;
  if (seconds < 86400) return `${Math.floor(seconds / 3600)} 小时前`;
  if (seconds < 86400 * 7) return `${Math.floor(seconds / 86400)} 天前`;
  return fmtDateTime(value);
}

function fmtMinutes(totalMinutes) {
  const minutes = Number(totalMinutes);
  if (!Number.isFinite(minutes)) return '—';
  if (minutes < 60) return `${minutes} 分钟`;
  const hours = Math.floor(minutes / 60);
  const rest = minutes % 60;
  return rest === 0 ? `${hours} 小时` : `${hours} 小时 ${rest} 分`;
}

function textSnippet(text, length = 80) {
  const value = String(text || '').replace(/\s+/g, ' ').trim();
  return value.length > length ? `${value.slice(0, length)}…` : value;
}

function sourceTypeText(value) {
  const key = value ? String(value) : '';
  return SOURCE_TYPE_ZH[key] || key || '—';
}

function visibilityText(value) {
  const key = value ? String(value) : '';
  return VISIBILITY_ZH[key] || key || '—';
}

function channelText(value) {
  const key = value ? String(value) : '';
  return CHANNEL_ZH[key] || key || '—';
}

function actorText(value) {
  const key = value ? String(value) : '';
  return ACTOR_ZH[key] || key || '系统';
}

function modeText(value) {
  const key = value ? String(value) : '';
  return PUBLISH_MODE_ZH[key] || key || '未知模式';
}

function countdownNode(expiresAt) {
  const node = h('span', { class: 'countdown', dataset: { expires: expiresAt || '' } });
  updateCountdownNode(node);
  return node;
}

function updateCountdownNode(node) {
  const iso = node.dataset.expires;
  if (!iso) { node.textContent = '—'; return; }
  const target = toDate(iso);
  if (!target) { node.textContent = '时间未知'; return; }
  const ms = target.getTime() - Date.now();
  if (ms <= 0) {
    node.textContent = '已过期';
    node.classList.add('expired');
    node.classList.remove('urgent');
    return;
  }
  node.classList.remove('expired');
  const total = Math.floor(ms / 1000);
  const hours = pad2(Math.floor(total / 3600));
  const minutes = pad2(Math.floor((total % 3600) / 60));
  const seconds = pad2(total % 60);
  node.textContent = `${hours}:${minutes}:${seconds}`;
  node.classList.toggle('urgent', total < 1800);
}

function taskById(taskId) {
  return state.tasks.find((item) => item && item.task && item.task.taskId === taskId) || null;
}

function approvalById(approvalId) {
  return state.approvals.find((item) => item && item.approvalId === approvalId) || null;
}

function groupCounts(tasks) {
  const counts = {};
  for (const group of TASK_GROUPS) counts[group.key] = 0;
  for (const item of tasks) {
    const stateValue = item && item.task ? item.task.state : '';
    const group = TASK_GROUPS.find((candidate) => candidate.states.includes(stateValue));
    if (group) counts[group.key] += 1;
  }
  return counts;
}

function healthRows(health) {
  const wechat = health.wechatChannel ?? health.wechatAgent;
  return [
    { name: '数据库', status: health.database, message: health.database === 'ok' ? 'SQLite 本地数据库可用' : '数据库状态未知或异常' },
    { name: '模型', ...health.llm },
    { name: health.wechatChannel ? '微信通道（桌面）' : 'WeChatAgent', ...wechat },
    { name: '桌面执行器', ...health.desktopExecutor },
    { name: '配图服务', ...health.images },
  ];
}

function healthIssues(health) {
  if (!health) return [];
  return healthRows(health).filter(row => row.status && row.status !== 'ok').map(row => row.name);
}

export { actorText, approvalById, channelText, countdownNode, fmtClock, fmtDateTime, fmtMinutes, fmtRelative, groupCounts, healthIssues, healthRows, modeText, sourceTypeText, taskById, textSnippet, updateCountdownNode, visibilityText };
