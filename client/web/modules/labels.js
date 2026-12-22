const SVG_NS = 'http://www.w3.org/2000/svg';

const STATE_ZH = {
  IDEA_CREATED: '已选题',
  DRAFTING: '写稿中',
  DRAFT_READY: '草稿就绪',
  IMAGE_REQUIRED: '需要配图',
  IMAGE_PENDING: '配图等待中',
  IMAGE_READY: '配图就绪',
  REVIEWING: '审核中',
  READY_FOR_APPROVAL: '待审批',
  READY_TO_PUBLISH: '待直接发表',
  APPROVED: '已批准',
  QUEUED: '排队中',
  PREPARING: '准备中',
  PREPARED: '已准备',
  PUBLISHING: '发表中',
  PUBLISHED: '已发表',
  UNCERTAIN: '结果不确定',
  FAILED: '失败',
  CANCELLED: '已取消',
  EXPIRED: '已过期',
};

const STATE_TONE = {
  IDEA_CREATED: 'info',
  DRAFTING: 'info',
  DRAFT_READY: 'info',
  IMAGE_REQUIRED: 'warn',
  IMAGE_PENDING: 'warn',
  IMAGE_READY: 'info',
  REVIEWING: 'info',
  READY_FOR_APPROVAL: 'warn',
  READY_TO_PUBLISH: 'primary',
  APPROVED: 'primary',
  QUEUED: 'primary',
  PREPARING: 'primary',
  PREPARED: 'info',
  PUBLISHING: 'warn',
  PUBLISHED: 'ok',
  UNCERTAIN: 'warn',
  FAILED: 'danger',
  CANCELLED: 'muted',
  EXPIRED: 'muted',
};

const TERMINAL_STATES = new Set(['PUBLISHED', 'FAILED', 'CANCELLED', 'EXPIRED']);

const APPROVAL_STATUS_ZH = {
  pending: '待审批',
  approved: '已批准',
  rejected: '已拒绝',
  expired: '已过期',
  consumed: '已核销',
  superseded: '已失效',
};

const APPROVAL_STATUS_TONE = {
  pending: 'warn',
  approved: 'ok',
  rejected: 'danger',
  expired: 'muted',
  consumed: 'info',
  superseded: 'muted',
};

const ATTEMPT_STATE_ZH = {
  PLANNED: '已计划',
  PREPARING: '准备中',
  PREPARED: '已准备',
  PUBLISHING: '发表中',
  PUBLISHED: '已发表',
  UNCERTAIN: '结果不确定',
  VERIFIED: '已核验',
  FAILED: '失败',
  CANCELLED: '已取消',
};

const ATTEMPT_TONE = {
  PLANNED: 'muted',
  PREPARING: 'info',
  PREPARED: 'info',
  PUBLISHING: 'warn',
  PUBLISHED: 'ok',
  UNCERTAIN: 'warn',
  VERIFIED: 'ok',
  FAILED: 'danger',
  CANCELLED: 'muted',
};

const ADAPTER_ZH = {
  ok: '正常',
  degraded: '降级',
  unavailable: '不可用',
  not_configured: '未配置',
  not_tested: '未测试',
};

const ADAPTER_TONE = {
  ok: 'ok',
  degraded: 'warn',
  unavailable: 'error',
  not_configured: 'muted',
  not_tested: 'muted',
};

const SOURCE_TYPE_ZH = {
  owner_topic: '所有者主题',
  saved_opinion: '收藏观点',
  public_news: '公开新闻',
  owner_article: '所有者文章',
  owner_image: '所有者图片',
  book_review: '书评',
  film_review: '影评',
  science_reflection: '科学思考',
  history_extension: '历史延伸',
  creative_expression: '创作表达',
  chat_signal: '聊天信号',
  manual: '手动',
};

const SOURCE_TYPE_OPTIONS = [
  { value: '', label: '自动判断（推荐）' },
  { value: 'owner_topic', label: '所有者主题 owner_topic' },
  { value: 'saved_opinion', label: '收藏观点 saved_opinion' },
  { value: 'public_news', label: '公开新闻 public_news' },
  { value: 'owner_article', label: '所有者文章 owner_article' },
  { value: 'owner_image', label: '所有者图片 owner_image' },
  { value: 'book_review', label: '书评 book_review' },
  { value: 'film_review', label: '影评 film_review' },
  { value: 'science_reflection', label: '科学思考 science_reflection' },
  { value: 'history_extension', label: '历史延伸 history_extension' },
  { value: 'creative_expression', label: '创作表达 creative_expression' },
  { value: 'chat_signal', label: '聊天信号 chat_signal' },
  { value: 'manual', label: '手动 manual' },
];

const PUBLISH_MODE_ZH = {
  PREPARE_ONLY: '仅准备不发表',
  APPROVAL_REQUIRED: '审批后发表',
  POLICY_AUTONOMOUS: '不审批直接发表',
};

const VISIBILITY_ZH = { PUBLIC: '公开', PRIVATE: '私密', PARTIAL: '部分可见' };

const CHANNEL_ZH = { manual_admin: '本机管理', wechat_owner: '微信所有者', cli: '命令行', manual: '本机管理' };

const ACTOR_ZH = {
  owner: '所有者',
  agent: '智能体',
  manual_admin: '本机管理',
  wechat_owner: '微信所有者',
  scheduler: '调度器',
  system: '系统',
};

const AUDIT_ACTION_ZH = {
  state_transition: '状态流转',
  idea_created: '生成候选想法',
  idea_rejected: '候选未通过',
  idea_silence: '选择沉默',
  draft_reviewed: '草稿审核',
  approval_requested: '申请审批',
  approval_approved: '批准审批',
  approval_rejected: '拒绝审批',
  approval_consumed: '核销审批',
  desktop_prepared: '准备朋友圈界面',
  publish_uncertain: '发表结果不确定',
  uncertain_resolved: '人工核对结果',
  autonomous_cycle_failed: '自主创作失败',
  owner_command_failed: '所有者命令失败',
};

const TASK_GROUPS = [
  { key: 'approval', label: '待审批', color: '#ffb547', states: ['READY_FOR_APPROVAL'] },
  { key: 'approved', label: '待执行', color: '#5b8cff', states: ['READY_TO_PUBLISH', 'APPROVED', 'QUEUED', 'PREPARING', 'PREPARED'] },
  { key: 'published', label: '已发表', color: '#3ddc97', states: ['PUBLISHED'] },
  { key: 'abnormal', label: '失败 / 取消', color: '#ff5d73', states: ['FAILED', 'UNCERTAIN', 'EXPIRED', 'CANCELLED'] },
  {
    key: 'drafting',
    label: '创作中',
    color: '#8b93a8',
    states: ['IDEA_CREATED', 'DRAFTING', 'DRAFT_READY', 'IMAGE_REQUIRED', 'IMAGE_PENDING', 'IMAGE_READY', 'REVIEWING'],
  },
];

export { ACTOR_ZH, ADAPTER_TONE, ADAPTER_ZH, APPROVAL_STATUS_TONE, APPROVAL_STATUS_ZH, ATTEMPT_STATE_ZH, ATTEMPT_TONE, AUDIT_ACTION_ZH, CHANNEL_ZH, PUBLISH_MODE_ZH, SOURCE_TYPE_OPTIONS, SOURCE_TYPE_ZH, STATE_TONE, STATE_ZH, SVG_NS, TASK_GROUPS, TERMINAL_STATES, VISIBILITY_ZH };
