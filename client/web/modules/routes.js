// 首次启动自动配置引导：检测/预览可以自动开始，写入必须二次确认。
// 主动关闭后按客户端版本记录 localStorage，升级版本后才会再次自动弹出。
const FIRST_RUN_DISMISS_PREFIX = 'dsh-moments.firstrun-welcome.dismissed.';

const FIRST_RUN_POLL_INTERVAL_MS = 1500;

const FIRST_RUN_POLL_LIMIT = 4;

const ROUTES = {
  dashboard: { title: '概览', subtitle: '系统状态与最近活动' },
  setup: { title: '首次配置', subtitle: '从连接、演练到发表，每一步都有验收依据' },
  compose: { title: '创作', subtitle: '生成草稿并提交审批（不会准备或发表）' },
  approvals: { title: '待审批', subtitle: '逐条核对正文、内容哈希与可见范围' },
  tasks: { title: '任务', subtitle: '跟踪每个任务的状态时间线与发布尝试' },
  history: { title: '历史', subtitle: '已发表记录与候选主题' },
  settings: { title: '设置', subtitle: '连接信息、人格预览与所有者控制' },
};

const POLLABLE = new Set(['dashboard', 'approvals', 'tasks']);

const POLL_INTERVAL_MS = 15000;

export { FIRST_RUN_DISMISS_PREFIX, FIRST_RUN_POLL_INTERVAL_MS, FIRST_RUN_POLL_LIMIT, POLLABLE, POLL_INTERVAL_MS, ROUTES };
