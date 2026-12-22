const SETUP_ERROR_ROWS = [
  { code: 'TOKEN_MISSING', symptom: '能打开页面但无法读取数据', cause: '客户端管理令牌路径缺失或不可读', fix: '第 01 步核对 tokenFile 与 DSH adminServer.tokenFile；只填写路径，重载插件后重启 EXE。' },
  { code: 'ADMIN_API_UNREACHABLE', symptom: '插件管理 API 无响应', cause: 'DSH 未运行、插件未加载或地址错误', fix: '先打开 DSH 并确认插件启用，检查 18766 与管理地址。' },
  { code: 'WECHAT_ACCOUNT_NOT_VERIFIED', symptom: 'WeChatAgent 无法确认账号', cause: 'Reader/Hook 未就绪、鉴权失败或账号不一致', fix: '第 03 步检查真实服务地址与鉴权文件，第 04 步核对账号。' },
  { code: 'ACCOUNT_MISMATCH', symptom: '准备或发表被账号校验阻止', cause: '当前登录会话、审批账号与预期账号不一致', fix: '修复第 04 步绑定，重启 EXE，再重新审批。' },
  { code: 'DESKTOP_UNAVAILABLE', symptom: '执行器不可用', cause: '未启动、插件未启用执行器或令牌路径不一致', fix: '确认只运行一个管理员 EXE，检查第 05、06 步及 18765。' },
  { code: 'PRIVILEGE_REQUIRED', symptom: '输入操作被拒绝', cause: '未取得管理员权限或不在同一用户会话', fix: '完整退出后允许 UAC，保持微信与 EXE 在同一交互桌面。' },
  { code: 'OCR_UNAVAILABLE', symptom: 'OCR 健康失败', cause: '运行库、模型或系统语言组件缺失', fix: '保留完整 _internal 目录，检查执行器日志；修复后重新准备验收。' },
  { code: 'CLIENT_VERSION_UNSUPPORTED', symptom: '微信界面操作不受支持', cause: '真实版本或界面布局尚未验证', fix: '停用发表，先做对应版本的只准备适配；声明旧基线不代表新版本已经支持。' },
  { code: 'EDITOR_NOT_OPENED', symptom: '没有正确打开编辑器', cause: '窗口、DPI、锁屏、会话或版本不匹配', fix: '保持微信可见、桌面解锁，返回第 05 步核对布局与截图。' },
  { code: 'CONTENT_CHANGED', symptom: '已批准内容校验不通过', cause: '正文、图片、范围或账号已变化', fix: '废弃旧审批，重新核对当前内容并审批。' },
  { code: 'PUBLISH_MODE_DISABLED', symptom: '无法发表', cause: '插件或 EXE 仍为只准备模式', fix: '完成只准备验收后，按第 08 步在设置页应用并同步第二或第三档模式。' },
  { code: 'PUBLISH_UNCERTAIN', symptom: '点击后无法确认结果', cause: '发表结果缺少可靠证据', fix: '停止重试，人工查看朋友圈，再核验或人工确认；不要重复点击。' },
];

const SETUP_SAFETY = [
  '勾选表示你已执行并核对该步骤；服务自检、只准备验收和真实发布验收分别记录，不互相替代。',
  '默认只准备。请在设置中显式选择三级发表模式；审批档保留逐条审批，免审批档仅跳过人工审批。',
  '修改正文、图片、可见范围或账号后重新审批；遇到 UNCERTAIN 先人工核对，不自动重发。',
  '暂停与 Kill Switch 随时可用；每日上限、时间段与间隔按插件配置生效。',
  '令牌与账号文件只保留在本机；教程不会自动批准、发表、删除或开启后台发送。',
  '几何驱动需要登录、解锁的交互桌面；“后台调度”不意味着锁屏也能发或完全不占用鼠标。',
];

// 让“复制命令”在 Windows 剪贴板里保留换行与反斜杠（原样写入）。
function setupCommandText(step) {
  return (step.blocks || [])
    .filter((block) => block.type === 'cmd')
    .map((block) => block.code)
    .join('\n\n');
}

export { SETUP_ERROR_ROWS, SETUP_SAFETY };
