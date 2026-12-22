const installationSteps = [
  {
    id: 'plugin', letter: '01', title: '准备程序与数据目录',
    summary: '确认 EXE、DSH 插件、配置文件分别放在哪里。',
    goal: 'EXE 提供管理界面和内置桌面执行器；DSH 插件负责模型、任务、审批和数据库。两者需要同时运行，并读取同一个项目数据目录。',
    prereqs: ['使用完整解压的 1.1.9 或更新 EXE 包，保留旁边的 _internal 目录。', '已安装 DSH 并启用 dsh-moments-agent 插件；先登录 DSH 的模型账号。', '准备好已登录的 Windows 微信；首次先验证纯文字内容。'],
    blocks: [
      { type: 'ul', items: ['先打开 DSH，确认插件列表中 dsh-moments-agent 为已启用。EXE 不会替你启动 DSH。', '关闭旧版客户端与旧版独立执行器，再双击 DSH-Moments-Client.exe，在 Windows UAC 中允许管理员运行。', '先看「设置 → 本机地址自动发现」，核对 DSH、WeChatAgent、已注册插件及 profile。可点击「填入检测到的连接」，再核对客户端配置卡并保存。检测不到时手填：管理 API 示例 http://127.0.0.1:18766，令牌文件与数据目录以实际运行插件为准。', '插件目录示例 D:\\dsh插插\\dsh-moments-agent；本教程会尽量替换为自动读取的本机位置。多份安装时应核对当前 profile。', '地址和令牌路径保存后即时生效。内置执行器的数据目录变更需要完整退出并重启 EXE；界面会提示。可从客户端退出按钮立即停止。'] },
      { type: 'cmd', label: '只检查路径是否存在（不读取令牌）', code: String.raw`$project = 'D:\dsh插插\dsh-moments-agent'
Test-Path "$project\dist\index.js"
Test-Path "$project\data\admin-token.txt"
Get-NetTCPConnection -State Listen -ErrorAction SilentlyContinue | Where-Object LocalPort -in 18765,18766,18770 | Select-Object LocalPort,OwningProcess`, note: '18766 属于 DSH；18765 与 18770 应属于同一个 EXE 进程。项目已安装的用户不需要重新执行 npm install/build。' },
      { type: 'callout', tone: 'info', title: '三个配置位置', text: 'EXE 目录/client/moments-client.json：客户端连接；DSH profile 的 cordis.patch.yml：插件完整配置；项目 data/desktop-account.txt：执行器预期账号。进度勾选只记录阅读情况，不会替你修改这些配置。' },
    ],
    expected: ['客户端页面可打开，顶栏显示已连接。', '管理令牌文件存在；环境自检中的插件与数据库正常。', '18765、18770 同 PID，18766 单独由 DSH 提供。'],
    troubleshoot: [{ problem: '页面可打开但无法连接插件', action: '检查 DSH 是否正在运行、插件是否启用，以及管理 API 和令牌路径。客户端设置页只管理连接，不会启动或修改 DSH 插件。' }, { problem: '端口被占用', action: '先核对 OwningProcess 对应的程序，仅退出本项目旧客户端/旧执行器。不要结束所有 Python 或 DSH 进程。' }],
    codes: ['TOKEN_MISSING', 'ADMIN_API_UNREACHABLE', 'DESKTOP_UNAVAILABLE'],
  },
  {
    id: 'model', letter: '02', title: '连接模型与设置人格',
    summary: '模型健康、人格可读，先验证一条普通草稿。',
    goal: '文字生成和审核由 DSH 的模型完成。先确保模型可用，再配置表达习惯；模型健康不等于微信已具备发表条件。',
    prereqs: ['第 01 步已连接到插件管理 API。', 'DSH 模型账号已登录，或你已配置可用的模型提供方。'],
    blocks: [
      { type: 'ul', items: ['在 DSH 的模型设置中确认可调用的提供方与模型。本机配置为 provider=deepseek-account、model=deepseek-flash；只有你的 DSH 也提供这些名称时才使用。', '在「设置 → 人格」填写立场、表达方式、禁区和希望少用的措辞，并保存。不要写入账号密码或令牌。', '回到本页点击环境自检，确认「模型 / LLM」为可用。若失败，先在 DSH 内解决登录、额度或模型名称问题。', '进入「创作」，使用一段普通测试主题生成草稿，检查文风与审核结果。不提交审批、不点击准备或发表也可以验证生成能力。'] },
      { type: 'callout', tone: 'info', title: '先完成纯文字链路', text: '首次使用选择纯文字、默认公开范围。微信 4.2.1.11 已实测隐身模式的公开单图发表。使用其他版本、图片数量或可见范围时，请先核对微信准备截图。' },
    ],
    expected: ['环境自检模型状态为可用。', '人格内容保存并能重新读取。', '普通主题能生成草稿，正文与审核结果可查看；微信尚未发生任何操作。'],
    troubleshoot: [{ problem: 'LLM_NOT_CONFIGURED / 模型不可用', action: '核对 DSH 模型账号登录和 llm.provider/model；修改插件配置后重载插件，再重新检查。' }, { problem: '模型选择沉默或审核未通过', action: '先看具体理由。缺少内容、重复表达或触发禁区时不一定是配置故障；换一个具体、普通的主题重试生成。' }],
    codes: [],
  },
  {
    id: 'wechatagent', letter: '03', title: '连接 WeChatAgent（可选）',
    summary: '读取真实服务地址，确认 Reader 与 Hook 指向同一账号。',
    goal: '桌面执行器默认直接核对当前微信进程的账号。若只使用桌面朋友圈，可跳过本步；使用社交记忆时再配置 Reader。',
    prereqs: ['已安装并按 WeChatAgent 自身文档配置 Reader / Hook。', '微信已登录，且处于当前 Windows 用户的交互桌面。'],
    blocks: [
      { type: 'ul', items: ['打开 WeChatAgent 面板，按该版本的服务说明启动 Reader 与 Hook，确认微信已登录。', '记录面板实际显示的 Reader 与 Hook 地址。本机使用 http://127.0.0.1:5031 与 http://127.0.0.1:30001；它们不是所有安装环境的默认端口。', '需要鉴权时，从该安装的配置中找到 readerConfigPath 或 readerTokenFile/hookTokenFile 的真实路径。只填路径，不将令牌正文粘贴到界面、截图或 YAML。', '第 06 步把地址与令牌路径写入插件配置并重载。之后回到环境自检，确认 Reader/Hook 健康且账号一致。'] },
      { type: 'cmd', label: '检查服务端口是否监听（将端口替换为面板显示值）', code: String.raw`Get-NetTCPConnection -State Listen -ErrorAction SilentlyContinue | Where-Object LocalPort -in 5031,30001 | Select-Object LocalPort,OwningProcess`, note: '监听只证明服务存在；是否鉴权成功、账号是否一致，以插件 WeChatAgent 健康结果为准。' },
    ],
    expected: ['Reader 与 Hook 服务均正常，插件 WeChatAgent 状态为正常。', '插件报告两端账号一致；仅有端口监听不算完成。'],
    troubleshoot: [{ problem: 'Reader / Hook 未连接', action: '核对实际地址、端口、对应安装的令牌文件与服务状态；不要混用另一个 WeChatAgent 安装目录的配置。' }, { problem: 'Reader 与 Hook 账号不一致', action: '停止准备与发表，重新核对两端登录会话。切换微信账号后，应重启相关服务并重新审批内容。' }],
    codes: ['WECHAT_ACCOUNT_NOT_VERIFIED'],
  },
  {
    id: 'account', letter: '04', title: '绑定你自己的微信账号',
    summary: '核对执行器使用的已登录微信账号。',
    goal: '默认由内置执行器实时核验账号。设置预期账号后，每次准备和发表还会比对绑定值。',
    prereqs: ['微信已登录。', '客户端与插件使用同一数据目录。'],
    blocks: [
      { type: 'ul', items: ['打开环境自检，确认微信已登录、桌面可交互。', '如需绑定固定账号，将已核实的账号目录名写入数据目录的 desktop-account.txt，再重启客户端。', '选择 Reader 账号来源时，再配置上一步的服务。切换微信账号后应重新审批。'] },
    ],
    expected: ['当前会话与审批账号一致，准备时能读回正文。'],
    troubleshoot: [{ problem: 'ACCOUNT_MISMATCH', action: '核对当前登录账号和数据目录中的绑定值，重启执行器并重新准备。' }],
    codes: ['ACCOUNT_MISMATCH'],
  },
  {
    id: 'executor', letter: '05', title: '验收管理员执行器与 OCR',
    summary: '同进程、管理员、OCR、桌面和版本条件逐项核对。',
    goal: 'EXE 已内置执行器和 OCR，不需要另开 Python 执行器。接口能响应只表示服务启动，仍需要验证微信界面与版本适配。',
    prereqs: ['第 04 步账号文件已保存，并已重启 EXE。', '微信在当前桌面登录，桌面未锁定、远程桌面未断开。'],
    blocks: [
      { type: 'ul', items: ['启动 EXE 并允许 UAC。环境自检应显示内置执行器、driver=geometry、管理员=true、OCR=true。', '18765 和 18770 必须属于同一个 EXE 进程；不要另外运行 desktop/server.py。', '把微信恢复为可见窗口，尽量使用已验证的窗口布局和缩放。当前几何导航基线为约 1200×900，仍需通过下一步真实准备截图验收。', '查看「检测版本」与「声明基线」。目前代码基线是 4.1.10.27；本机曾检测到 4.1.15.13。两者不一致时不能把健康通过当成界面适配完成。', '若版本或窗口结构不一致，应先完成对应版本的只准备验收；不要把 --client-version 改成旧版号来宣称新版本已支持。'] },
      { type: 'callout', tone: 'warn', title: '准备成功才是界面操作的证据', text: '管理员与 OCR 自检通过，不能证明点击位置、朋友圈编辑器和发布按钮都匹配。保留 PREPARE_ONLY，先检查第 07 步的真实截图与正文匹配，再决定是否启用发表。' },
      { type: 'cmd', label: '必要时检查执行器日志', code: String.raw`Get-Content 'D:\dsh插插\dsh-moments-agent\data\desktop\executor.log' -Tail 40`, note: '日志路径随 dataDir 改变。分享日志前检查其中的本机路径、账号或正文信息。' },
    ],
    expected: ['管理员=true、OCR=true，内置执行器端口可达且与客户端同 PID。', '微信运行、已登录、桌面可交互且未锁定。', '检测到的微信版本已核对；版本差异在真实准备前保持为待验收。'],
    troubleshoot: [{ problem: 'PRIVILEGE_REQUIRED', action: '完整退出 EXE 后重新启动，在 UAC 中允许。微信与执行器应在同一 Windows 用户会话。' }, { problem: 'OCR_UNAVAILABLE', action: '使用完整解压的新包，保留 _internal 与 OCR 模型。先查看日志中 DLL/模型缺失提示；系统 OCR 回退还依赖 Windows 语言包。' }, { problem: 'CLIENT_VERSION_UNSUPPORTED / EDITOR_NOT_OPENED', action: '核对真实微信版本、窗口尺寸和布局。需要版本适配时先停止发表，在准备模式中修复与验收。' }],
    codes: ['PRIVILEGE_REQUIRED', 'OCR_UNAVAILABLE', 'CLIENT_VERSION_UNSUPPORTED', 'EDITOR_NOT_OPENED'],
  }
];

export { installationSteps };
