# 隐身窗口接力：设计、实现与验收

从 DSH 面板首次启动且没有保存输入偏好时，客户端使用隐身接力。独立客户端保留前台输入默认值。已保存的选择优先于两者。2026-11-18 在 Windows 微信 4.2.0.13 上实测了独立朋友圈接力、后台双向滚动和两段纯文字草稿。该版本的实测范围为只准备模式。早期前台抢占与内嵌画布接线记录分别见 [11-08 验收](audit/QUIET_RELAY_2026-11-08.md) 和 [11-11 验收](audit/QUIET_DRIVER_2026-11-11.md)。

## 微信 4.2.2.14 游戏前台实录

2026-12-29，在独立演示环境使用 DSH 内嵌桌面执行器、本机账号核验和隐身接力。DeepSeek Flash 依据角色及授权素材选题并生成正文。审核、排期后，微信独立编辑器读回正文及公开范围。仅提交一次，列表出现新增正文，任务为 `PUBLISHED`，发表尝试为 `VERIFIED`。

从开始准备到列表核验完成共 38.618 秒。全屏运行的本地赛车游戏收到 29 次由程序发送的方向键，连击从 22 增至 45。Windows 未记录前台切换，2,217 次前台采样均指向游戏。结果仅覆盖本局输入和焦点，未测量帧率开销、独占全屏或其他游戏。验收结束后已关闭演示环境的自动创作和自动发送。

## 微信 4.2.1.11 独立发表

2026-12-03，使用主程序内置执行器和本机账号来源，经过审批公开发表一条纯文字朋友圈。准备耗时 10.99 秒。提交前识别独立编辑面板、完整正文和公开标签，提交后在独立列表读回新增正文。完整记录在本机 `data/desktop/accept-1203-direct/report.json`，同目录保留准备及发表后的截图。滚动探针在 8 行文字上测得一致的 −65 像素位移，微信进入前台事件为 0，起止前台和鼠标的联合采样值有变化。

第二次逐条审批后，公开发表「朋友圈图片功能验收」及一张指定测试图。准备耗时 8.77 秒，发表前比对编辑器缩略图，发表后比对新动态正文下方的图片。本机记录位于 `data/desktop/accept-1203-direct-image/report.json`。另在九图草稿中核对全部缩略图及顺序后取消。

内置执行器默认使用 `local`。它查询 Windows Restart Manager，确认微信主窗口所属进程实际使用唯一账号目录。缺少证据、多账号匹配或审批账号不一致会阻止发表。原先由 Reader 校验账号的部署可显式选择 `--trusted-account-source wechatagent`。4.2.1.11 的隐身发表要求本机账号来源和独立朋友圈窗口。逐条审批模式还需有效审批，自主模式仍须通过账号、内容、时段及频次检查。

## DSH 内嵌图文验收

2026-12-22 在 Windows 微信 4.2.1.11 上，DSH 工作台和内置执行器使用同一个客户端进程。微信通道通过桌面账号核验，配图服务使用本地插画。使用本地 Qwen 完成选题、创作与文字审核，生成并审核一张 1024 × 1024 的 PNG。通过内嵌面板使用的本机 API 在自主模式下公开提交一次，微信独立列表读回正文和同一张图片，任务为 `PUBLISHED`，唯一尝试为 `VERIFIED`。发布包中的驱动另行对准备与发表截图做了离线复核。

独立导航和滚轮验收中，7 行文字一致向上移动 64 像素，微信前台事件数为 0，前台窗口与光标的起止采样一致，窗口租约全部释放。这些指标仅覆盖该次导航和滚动。完整发表期间的每一帧未做录像分析。

## 目标与实现选择

采用伪最小化（保持 restored/visible，使用透明样式或 DWM 遮蔽）+ PrintWindow 内存画布 + HWND 消息输入。这里的“离屏画布”是内存 DC，不是把真实窗口移到负坐标；保留原位置可避免微信重排布局和滚轮坐标溢出。原有 `offscreen.py` 的移动窗口测试保留为独立能力。

| 环节 | 已实现 | 验证边界 |
| --- | --- | --- |
| 双窗口绑定 | 先绑定主窗口，打开入口后按同 PID、类名与标题识别 SNS，再将输入和截图坐标系一起切换 | `SnsWnd`、`mmui::SNSWindow` 是候选类名，不据此推断 3.9/4.x 全版本兼容；兼容现有 Qt 窗口候选 |
| 降低闪现 | 点击入口前启动进程级 WinEvent CREATE/SHOW 监听，并保留 10 ms 间隔轮询；新窗口设置 LAYERED、TRANSPARENT、NOACTIVATE、Alpha=0 | 已覆盖的 GUI 线程可在显示前遮蔽新窗口。首次像素闪现仍缺高速录像验收 |
| 滚轮 | 客户区坐标通过目标子 HWND 的 ClientToScreen 转为屏幕坐标；有符号 16 位检查；负 delta 正确打包 | 消息入队、画面改变均不等于动态列表已滚动 |
| 伪激活 | `WM_ACTIVATE/WA_ACTIVE` 仅作显式可选提示，发送后复查焦点 | 默认关闭；它可能触发焦点变化，不是“后台输入必然生效”的开关 |
| 清理 | prepare/publish 整段事务持有窗口租约，成功、异常、取消均在退出时恢复原样式与分层属性 | 本机实测执行器强制退出或心跳过期后由目标侧恢复记录还原两个窗口 |

核心文件：`desktop/quiet_session.py`、`desktop/background_input.py`、`desktop/geometry_driver.py`、`desktop/moments_editor.py`。客户端设置新增“隐身接力（实验性）”，保存到 `client/desktop-input.json`，重启生效。

## 会话流程

1. 确认输入桌面与执行器线程桌面相同。屏保、锁屏或会话断开时暂停操作，通过账号、版本和权限检查后才修改窗口。
2. 微信正在前台时拒绝透明化，避免键盘输入落入不可见微信；先切换到执行器客户端或其他应用。
3. 保存主窗口和同进程内容窗口的扩展样式与已有 Alpha/色键；无法完整保存的分层窗口拒绝修改。
4. 透明化并开启监听。新创建的已知 SNS 类可在尚无标题时先隐藏，接力时仍需验证标题和唯一性。
5. 若已有唯一 SNS 窗口则复用；否则后台点击入口，驱动等待独立 SNS 1 秒；未找到时识别内嵌画布，不能仅凭没有 SNS 句柄判定成功。若内嵌画布上出现已识别的双框按钮，驱动点击它并等待独立窗口。接力超时即停止。只有准备模式允许留在无双框按钮的内嵌列表。多个候选、关闭/移动/最小化均终止。
6. SNS 画布可位于主窗口之外；切换后用 SNS 自身截图与矩形定位，不再被主窗口矩形裁剪。主窗口从独立画布的叠加层中排除。编辑器、菜单与鼠标消息路由共用同一组窗口层级。
7. 隐身模式的相机统一通过当前画面识别，禁止复用旧相机坐标；识别缺失或多义时停止。滚轮使用确认后的朋友圈内容区中心。准备后的租约按记录的画布类型复绑，仍核对窗口身份。
8. 原有正文读回、审批、发表权限与提交结果核验继续执行。新模式准备阶段仅尝试一次，发表不自动重试。
9. 先关闭监听，再逐一恢复窗口。恢复某个窗口失败仍继续恢复其他窗口；失败返回错误。已可能提交的发表返回 UNCERTAIN，避免补发。

每个窗口增加一次性 Win32 属性标记。窗口销毁会清除标记，避免同进程同类名的复用 HWND 被误恢复。恢复时仅撤销本模式修改的样式位，保留应用自行修改的其他位。已有分层窗口的 Alpha/色键按原值恢复。

2026-11-08 输入路由修正：透明窗口的命中测试不能作为明确 HWND 消息路由的可靠依据。现在按 `GetWindow(GW_CHILD/GW_HWNDNEXT)` 的层级和矩形找到子窗口，再校验客户区、PID 与父子关系；限制遍历次数并拒绝循环。输入仅允许当前画布范围及其上方的同进程内容窗口，与截图合成的层级保持一致。Win32 后端使用独立 ctypes DLL 对象，避免函数签名修改污染窗口枚举器；高频监听在读取标题前先按 PID 过滤。

## 启用与回退

解压 Windows 客户端后，可在设置页保存「隐身接力（实验性）」并重启，也可以从解压目录运行：

```powershell
.\DSH-Moments-Client.exe --quiet-background
```

从源码启动：

```powershell
python -X utf8 -m client.server --quiet-background
```

独立执行器（令牌等沿用既有启动参数）：

```powershell
python -X utf8 -m desktop.server --quiet-background --token-file data/desktop-token.txt
```

配置文件可使用：

```json
{
  "driver": "geometry",
  "geometryBackgroundInput": true,
  "geometryBackgroundCapture": true,
  "geometryQuietMode": true,
  "mode": "PREPARE_ONLY",
  "supportedVersions": ["4.1.10.27", "4.2.0.13"]
}
```

Windows 客户端、源码客户端及不带配置文件的独立执行器使用 `--quiet-background` 时会读取主窗口所属进程的实际文件版本。4.2.0.13 的隐身输入只开放 PREPARE_ONLY；切换为审批发表或自主发布模式后，驱动重新检查版本与模式。使用自定义配置文件时沿用文件的版本列表。只准备流程按当前窗口大小和实时控件定位。回退时在设置页更改输入方式并重启，同时移除启用隐身的命令行参数。

## 实机证据

| 日期 | 场景 | 本机证据目录 |
| --- | --- | --- |
| 11-25 | 启动修复后重新签名的 1.2.7 EXE，用 Edge 进入设置并点击只读定位。页面显示隐身接力，识别到 1365×974 微信窗口中的「发现」和「朋友圈」。页面服务与执行器的 PID 均为 33552。外部插件管理服务当时离线 | `data/desktop/main-integration/exe-ui-1125/` |
| 11-25 | 同一台机器、同一 DSH Python 和微信 4.2.0.13，各运行一次。打开独立窗口、输入并读回两段草稿由 28.133 秒降至 11.051 秒。两次均丢弃草稿并恢复窗口，记录到 0 次微信前台事件，前台窗口与光标的起止状态一致 | `data/desktop/main-integration/performance-1125.json` |
| 11-25 | 真实 OCR 引擎在 150 ms 探测期限下首次超时，同一驱动实例随后恢复中文识别能力 | `data/desktop/main-integration/ocr-recovery-1125.json` |
| 11-18 | EXE 1.2.7 的客户端与执行器共用同一 PID。设置页的诊断接口连续两次识别真实微信的「发现」及「朋友圈」入口，分别耗时 4.123 秒、1.797 秒 | `data/desktop/main-integration/exe-http.json` |
| 11-18 | 同一 Python 运行时交替识别两张真实编辑器截图，共六次。单次中位耗时由 2.972 秒降至 1.388 秒，逐帧文字和坐标一致 | `data/desktop/main-integration/ocr-timing.json` |
| 11-18 | 启动时仅有主窗口，自动打开独立朋友圈，切换截图和输入目标，再打开编辑器、逐段读回并丢弃草稿。记录 2 次显示前遮蔽、0 次微信前台事件 | `data/desktop/quiet-20261118/full-relay-verified/` |
| 11-18 | 独立朋友圈与主窗口重叠。修复前截到聊天页，修复后截到真实列表；5 行正文随滚轮上移 55 像素 | `data/desktop/quiet-20261118/independent-before-fix/`、`scroll-measured/`（同级） |
| 11-18 | 封面以外的固定工具栏。连续下滚、下滚、上滚，正文位移分别为 −56、−55、+55 像素 | `data/desktop/quiet-20261118/scroll-pinned/` |
| 11-18 | 客户端的实际配置入口识别运行版本与 OCR。独立窗口输入两段文字、读回并丢弃测试草稿，微信进入前台次数为 0 | `data/desktop/quiet-20261118/prepare-client-fixed/` |
| 11-15 | 主窗口和编辑器在强制退出及心跳过期两种情况下均恢复。停止 Python 监听后，原生显示前遮蔽的新窗口也在退出后恢复 | `data/desktop/quiet-recovery-20261115/` |
| 11-13 | 内嵌朋友圈准备两段文字并确认换行 | `data/desktop/quiet-editor-20261113/accepted-prepare/` |

只读探针要求事先手动打开独立朋友圈窗口：

```powershell
python -X utf8 -m desktop.quiet_probe
# 不需要打开朋友圈，只验证主窗口隐身截图与恢复：
python -X utf8 -m desktop.quiet_probe --main-only
# 可选：向现有朋友圈发送一次向下滚轮，不打开编辑器、不发表。
python -X utf8 -m desktop.quiet_probe --scroll
# 验证内嵌朋友圈的正式驱动滚轮路径：
python -X utf8 -m desktop.quiet_probe --embedded --scroll --driver
# 只有测试该兼容提示时才使用：
python -X utf8 -m desktop.quiet_probe --scroll --pseudo-activate
# 使用本程序自建的原生透明窗口验证消息路由，不操作微信：
python -X utf8 -m desktop.quiet_native_probe
```

报告和图片写入 `data/desktop/quiet-validation`，可能含个人信息，保持本机保存。驱动探针对比滚动前后当前内容区域的 OCR。至少三行唯一文字沿预期方向产生一致位移才记为 `scrollVerified=true`。缺少足够文字、两幅图没有重叠内容或已经到达边界时，报告保留截图供核对。

## 当前限制

- 4.2.1.11 已实测后台公开文字和单图发表。九图草稿已检查，九图真实发表及隐身删除尚未验收。4.2.0.13 的当前验收范围仅包含只读浏览和纯文字准备。
- 仍需要登录、解锁的交互桌面和匹配的进程完整性等级。不是锁屏/RDP 断开/Windows 服务会话执行方案。
- 支持在原生防护下先透明化、再非激活恢复最小化主窗口；退出时先恢复最小化状态再撤销透明化。原有布局与版本门禁仍有效。
- 准备结束后窗口恢复可见，等待审批期间不保持隐身；发布事务会重新获取租约并复核内容与目标身份。
- PrintWindow 对 GPU/Qt/mmui 的渲染结果取决于目标实现；无有效画面就停止，不改用桌面截图。编辑器/菜单超出当前 SNS 画布的部分仍不能合成，可能导致 OCR 拒绝操作。
- 隐身模式只向识别到的空白编辑器输入文字，并逐段 OCR 读回。原生防护会监测微信进入前台；普通后台输入仍采用原有前台/鼠标状态保护。
- 同进程内容窗口会在租约期间一起透明化；退出后恢复，不关闭用户窗口。

## 官方依据

- [WM_MOUSEWHEEL](https://learn.microsoft.com/en-us/windows/win32/inputdev/wm-mousewheel)：lParam 是屏幕坐标，坐标与滚轮增量需保留符号。
- [WM_ACTIVATE](https://learn.microsoft.com/en-us/windows/win32/inputdev/wm-activate)：默认窗口过程可能设置键盘焦点，因此不能把它视为保证不抢焦点的机制。
- [SetWinEventHook](https://learn.microsoft.com/en-us/windows/win32/api/winuser/nf-winuser-setwineventhook)：进程外通知异步送达，安装线程需消息循环。
- [PrintWindow](https://learn.microsoft.com/en-us/windows/win32/api/winuser/nf-winuser-printwindow)：目标应用负责绘制，调用具有阻塞性。
- [Layered Windows](https://learn.microsoft.com/en-us/windows/win32/winmsg/window-features)：透明度、鼠标穿透与分层窗口行为。
