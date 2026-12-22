# 后台截图与离屏验证

新增 `desktopExecutor.geometryBackgroundCapture: true`（1.2.4 默认 true）。此选项让 geometry 驱动的 OCR 和证据截图使用 PrintWindow 多窗口合成，取代屏幕 BitBlt；不会关闭点击、账号、内容一致性和发表权限校验。修改配置后重启执行器生效。

实现参考 https://github.com/Luofeng-Cloud/WeChat-AI-AutoReply 的 PrintWindow 思路，独立实现，不引入其聊天回复及全局键盘发送流程。

- 截取同进程主窗口及其上方相交的 Qt/微信/菜单窗口，按层级合成；忽略输入法辅助窗口。
- 支持负坐标，检查窗口位置、进程、层级及帧尺寸变化；失败不回退桌面截图。
- 最小化或隐藏窗口明确拒绝。PrintWindow 的超时是调用前后期限检查，无法中断已阻塞的 Windows 调用。
- `desktop.offscreen.parked_window` 提供不激活、不置顶的临时离屏上下文，正常结束和异常退出均尝试恢复位置；拒绝带独立编辑器的离屏移动，避免弹窗遗留。进程被强制终止时无法保证 finally 恢复。

管理员终端在项目目录执行：

```powershell
python -m desktop.capture_probe --offscreen
```

报告和截图保存在 `data/desktop/background-validation/`，包含私人界面，不纳入发布包。报告的 `CAPTURED_REQUIRES_VISUAL_CHECK` 仅表示 API 截图完成，还需要检查图像内容。

2026-11-01 验证：主聊天窗口 1200×901，离屏位置 (-3824,0)，真实截图人工检查通过，位置恢复成功且前台焦点未改变。普通权限 PrintWindow 返回错误 5，管理员权限成功。桌面回归 279 项：276 通过、3 跳过。

目前这证明后台读取和临时离屏截图可用，**不证明完全后台发表可用**。生产发送仍使用现有前台输入流程；未将微信长期停放屏外，也未启用后台直接发表。独立编辑器/菜单截图和完整后台输入需分别验收，不能用旧版真实发表结果替代。

补充实机验收：当前 WeChatAgent Hook 微信的朋友圈页面也通过离屏截图及人工图像检查，尺寸 1200×901，约 0.14 秒，恢复位置成功、前台焦点未改变。证据：data/desktop/background-validation-moments/report.json。本次没有发表新动态。
