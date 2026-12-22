const activationSteps = [
  {
    id: 'config', letter: '06', title: '保存完整插件配置并重载',
    summary: '填入自己的地址、路径、模型与账号；先保持只准备。',
    goal: 'DSH profile 的 config 按整行替换，不会深合并。下面是首轮纯文字验收的完整配置骨架；保留你已验证的服务鉴权字段与模型配置。',
    prereqs: ['已记录真实模型、Reader/Hook 地址、账号和 dataDir。', '先备份当前 profile；不要覆盖其中其他插件的配置。'],
    blocks: [
      { type: 'auto-config' },
      { type: 'cmd', label: '备份并打开当前 profile（以 DSH 实际使用的 profile 为准）', code: String.raw`$patch = Join-Path $env:USERPROFILE '.dsh\profiles\desktop\cordis.patch.yml'
Copy-Item -LiteralPath $patch -Destination ($patch + '.' + (Get-Date -Format 'yyyyMMdd-HHmmss') + '.bak')
notepad.exe $patch`, note: '使用的不是 desktop profile 时，先在 DSH 设置确认实际配置位置。只编辑 id=dsh-moments-agent 的那一行。' },
      { type: 'cmd', label: '插件行完整骨架：替换占位值后再保存', code: String.raw`- id: dsh-moments-agent
  name: dsh-moments-agent
  config:
    enabled: true
    dataDir: 'D:/dsh插插/dsh-moments-agent/data'
    publishMode: PREPARE_ONLY
    killSwitch: false
    scheduleEnabled: false
    ownerChannel: manual
    llm:
      provider: deepseek-account
      model: deepseek-flash
      timeoutMs: 90000
    wechatAgent:
      enabled: true
      readerBaseUrl: 'http://127.0.0.1:5031'
      hookBaseUrl: 'http://127.0.0.1:30001'
      readerConfigPath: null
      readerTokenFile: null
      hookTokenFile: null
      account: '替换为第04步核实的wxid'
      ownerWxid: '替换为审批所有者的真实ownWxid'
    desktopExecutor:
      enabled: true
      baseUrl: 'http://127.0.0.1:18765'
      tokenFile: 'D:/dsh插插/dsh-moments-agent/data/desktop-token.txt'
      timeoutMs: 120000
    adminServer:
      enabled: true
      port: 18766
      tokenFile: 'D:/dsh插插/dsh-moments-agent/data/admin-token.txt'
    images:
      providers: [manual-subscription, local-import]
      officialApiEnabled: false
      allowNetworkSearch: false
    policy:
      dailyLimit: 2
      minIntervalMinutes: 180
      quietHours: ['23:00', '08:00']
      timeZone: Asia/Singapore
      requireApproval: true
      approvalTtlMinutes: 120
      minScoreToPublish: 0.62
      humanize:
        enabled: false`, note: '替换 account、ownerWxid、模型、路径与服务地址；需要鉴权时用实际 tokenFile 或 readerConfigPath，不能照抄 null。这里 scheduleEnabled=false、humanize.enabled=false，避免配置过程中出现后台创作或自动发送。' },
      { type: 'ul', items: ['保存 YAML，在 DSH 中重载插件或重启 DSH，确认日志没有配置解析错误。本次更新还包含几何驱动的实时账号源适配，必须重载插件让新构建生效；只更新 EXE 不会更新 DSH 内存中的代码。', '回到 EXE 的「设置」，核对读取到的配置：publishMode=PREPARE_ONLY、desktopExecutor 已启用、两个自动化开关均关闭。', '点击本页环境自检。纯文字演练期间「仅准备」是正确模式；不是要求所有项目都变成允许发表。', '如果修改了 EXE 的 dataDir、令牌文件或预期账号，完整重启 EXE；只刷新页面不够。'] },
    ],
    expected: ['DSH 插件重载成功，数据库和模型可用。', 'PREPARE_ONLY 已生效，执行器可达，令牌路径匹配。', '首次手动演练时自主创作与拟人化自动发送都关闭。'],
    troubleshoot: [{ problem: '修改后原有功能消失', action: 'config 是整行替换；从备份合并恢复模型、WeChatAgent 鉴权、人格路径等已有字段。' }, { problem: '界面仍显示旧值', action: '确认编辑的是当前 DSH profile，并已重载插件。客户端连接设置不能修改插件发布模式。' }],
    codes: ['DESKTOP_UNAVAILABLE', 'PUBLISH_MODE_DISABLED'],
  },
  {
    id: 'approval', letter: '07', title: '完成第一条只准备演练',
    summary: '生成 → 审核 → 一次性审批 → 准备 → 人工核对截图。',
    goal: '用一条普通、公开的纯文字内容验证整条链路，停在微信编辑器内。首次配置的关键验收是准备内容正确，不能仅勾选清单。',
    prereqs: ['插件和 EXE 均保持 PREPARE_ONLY，自动发送关闭。', '处于允许操作的时间段，未触发暂停、Kill Switch、每日条数或最小间隔限制。'],
    blocks: [
      { type: 'ul', items: ['在「创作」中输入普通测试主题，生成纯文字草稿。检查生成正文、内容审核结论与公开可见范围。', '仅准备档：审核通过后可以直接准备；审批档：先在「待审批」页核对正文、账号、图片数量、范围与哈希并批准；第三档不创建逐条审批。', '进入该任务详情，点击「准备（不发表）」。保持微信窗口可交互，执行期间不要移动窗口或手动输入。', '查看准备结果和最新截图：微信编辑器已打开，正文逐字匹配，目标账号正确，没有发表。', '确认任务停在 PREPARED。演练结束可以从任务页取消，并在微信里关闭测试编辑器。不要将测试编辑器留给后续自动流程。'] },
      { type: 'callout', tone: 'warn', title: '未通过时停在这里', text: '截图缺失、文字不一致、位置偏移、账号错误或版本未适配时，先修复并重新审批。不要把“服务健康”或“已勾选”当成真实准备成功，也不要为了通过检查关闭 OCR。' },
    ],
    expected: ['任务达到 PREPARED，正文匹配且有可复核截图。', '朋友圈没有产生测试动态，尚未执行发表。', '失败可从具体错误码定位并修复；同一审批不用于修改后的内容。'],
    troubleshoot: [{ problem: '准备被时间策略阻止', action: '核对 Asia/Singapore 或你配置的时区、quietHours、每日上限和最近一条发布时间；等到允许时间，不要临时绕过审批。' }, { problem: 'CONTENT_CHANGED', action: '正文、图片、可见范围或账号改变后重新申请审批。' }, { problem: 'EDITOR_NOT_OPENED / OCR 不匹配', action: '返回第 05 步核对窗口、DPI、微信版本及 OCR；保留截图证据，不进入发表。' }],
    codes: ['CONTENT_CHANGED', 'EDITOR_NOT_OPENED', 'ACCOUNT_MISMATCH'],
  },
  {
    id: 'firstpost', letter: '08', title: '启用发表并完成最终验收',
    summary: '手动确认一条真实内容，再决定是否启用后台调度。',
    goal: '只准备通过后，才能有计划地启用真实发表。配置清单完成不等于已完成真实发布验收；请使用你确实愿意发表的内容。',
    prereqs: ['第 07 步已在当前微信版本、当前窗口布局上验证通过。', '本人能现场核对第一条真实内容及其发表结果。'],
    blocks: [
      { type: 'ul', items: ['完成新版插件重载后，在设置页的「发表模式」选择：仅准备不发表、审批后发表、不审批直接发表。首次真实验收建议选审批档；明确需要免逐条审批时才选第三档。', '点击「应用并同步模式」，确认选项。插件和同进程执行器会同步更新，模式保存在数据库，重启后继续生效；配置文件的默认值不会覆盖已保存的选择。', '环境自检应确认：插件模式与执行器一致。第二/三档 allowPublish=true，第一档 false；账号、OCR、管理员与交互桌面均就绪。', '用你愿意发表的内容完成审核。审批档先批准再发表；免审批档在任务页点击「直接发表」，程序准备并发送该条已审核内容，不再弹出逐条审批。', '同时核对微信朋友圈真实内容、任务/历史记录与截图证据。只有结果被确认，才记录为真实发布验收完成。', '出现 UNCERTAIN 时停止所有重试，先去微信检查，再在任务页核验或人工确认。需撤回时先在微信手动删除已确认的那一条。'] },
      { type: 'cmd', label: '完全退出旧实例后，以允许发表模式启动 EXE', code: String.raw`# 在解压后的 EXE 所在目录打开 PowerShell
Start-Process -FilePath '.\DSH-Moments-Client.exe' -Verb RunAs`, note: '启动后读取插件保存的三级模式并同步执行器；无法同步时保持仅准备。无需单独启动执行器。' },
      { type: 'callout', tone: 'info', title: '日常使用与退出', text: '保持 DSH 和管理员 EXE 运行，微信登录且桌面可交互。每次更新微信、切换账号或修改窗口布局后重新做只准备验收。静默自主发送的现有能力与后续方案见本页下方；本教程不会替你启用；三级模式可在设置中选择。' },
    ],
    expected: ['插件和执行器的发表开关同时正确，审批绑定当前内容与账号。', '第一条真实动态在微信与历史中一致，失败或不确定状态得到人工处理。', '若本次不准备真实发表，保留只准备模式并暂不标记本步通过。'],
    troubleshoot: [{ problem: 'PUBLISH_MODE_DISABLED', action: '在设置页重新应用三级模式，核对插件和执行器模式同步；先重载新版插件。' }, { problem: 'PUBLISH_UNCERTAIN', action: '禁止重复发表。先去微信核对，使用任务页的核验/人工确认收敛。' }, { problem: '微信提示文字未发送', action: '确认微信本身能正常使用、当前会话和客户端版本符合要求；先人工核对是否已发表，再处理失败原因。' }],
    codes: ['PUBLISH_MODE_DISABLED', 'PUBLISH_UNCERTAIN'],
  }
];

export { activationSteps };
