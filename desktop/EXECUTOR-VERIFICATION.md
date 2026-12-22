# 执行器测试、协议与依赖

[返回总览](./README.md)

## 测试

```bat
python desktop/tests/run_tests.py
python desktop/tests/run_tests.py -v
```

全部测试使用标准库 `unittest`，不联网、不启动真实微信、不点击桌面、不依赖 PIL/winsdk；
HTTP 测试在 `127.0.0.1` 临时端口启动真实 server，几何测试全部注入假截图/OCR/鼠标/剪贴板/管理员判定。

本机实测（2026-10-25，几何 1.1.9 修复后）：`python -X utf8 desktop/tests/run_tests.py`
→ **271 项，通过 269，失败 0，跳过 2**（跳过项为需要真实符号链接权限的用例）。
测试执行环境：系统 Python 3.11 运行全部测试通过；DSH Python 3.12 完成语法与模块导入检查
（DSH 3.12 受限沙箱不允许测试进程写临时目录，故测试用 Python 3.11 执行）。
另用 DSH Python 3.12 + winsdk 对第四轮证据图片做过**只读 OCR**验证（`zh-Hans-CN`，含 bbox）。

覆盖矩阵：

| 文件 | 覆盖内容 |
| --- | --- |
| `tests/test_server.py` | 协议端点、401/404/405、超大 body、PREPARE_ONLY 拒绝发表、批准后发布、重复 publish、内容/账号/哈希不一致、点击超时 uncertain、取消、EXECUTOR_BUSY、参数校验 |
| `tests/test_driver.py` | Fake 驱动、真实驱动 UIA 缺失降级、真实安装检测、窗口注入选择、PNG 编码、账号守卫 |
| `tests/test_editor.py` | prepare 编排与失败即停、上传失败、内容不一致、取消、截图路径安全、publish 防御与 UNCERTAIN |
| `tests/test_verifier.py` | 核验成功/不确定/异常、证据目录限制、正文/图片数不一致降级、不自动重试 |
| `tests/test_security.py` | 非回环拒绝、token 生成、配置加载、路径越界、符号链接/junction/ADS、日志脱敏 |
| `tests/test_wechat4_geometry.py` | 已知窗口 profile、坐标缩放、PIL 像素检测 |
| `tests/test_geometry_rgb.py` | 纯标准库 RGB 绿色按钮检测（含误报/尺寸校验/与 PIL 路径一致性） |
| `tests/test_ocr.py` | helper JSON 解析、中文空格规范化、文本匹配、token/toast、Provider 超时/坏 JSON/不可用 |
| `tests/test_geometry_driver.py` | 几何 status、导航/长按/粘贴 OCR+fallback、prepare 重试、图片/可见范围拒绝、发布缺按钮不点、有限重试、toast/unknown uncertain、OCR 核验、删除/回滚、非管理员门禁、OCR 不可用、server delete 端点、CLI/config、MomentsEditor 全链路 |
| `tests/test_window_normalization.py` | 物理像素窗口归一化、150% DPI 下按物理尺寸匹配 profile、非管理员自动门禁（未提权允许 / 提权或未知拒绝 / 配置强制拒绝）、前台守卫、编辑器不可见不盲点、原生 SetWindowPos 物理参数 |
| `tests/test_account_trust.py` | WeChatAgent 账号来源、assumed client version |

## 协议扩展（与协议文档的差异说明）

以下错误码/行为是桌面执行器对协议的必要补充，**不改变**协议主表语义：

| 扩展 | 用途 |
| --- | --- |
| `CANCELLED` | `POST /moments/cancel` 生效后，进行中的 `prepare` 返回 `ok:false, errorCode:"CANCELLED"`（HTTP 200） |
| `DESKTOP_UNSUPPORTED` | UIA/几何能力缺失、图片模式/非公开可见范围未实现等（来自 `src/domain/result.ts` 已有码） |
| `UIA_UNAVAILABLE` | 预留：底层 UIA 调用不可用（当前实现统一用 `DESKTOP_UNSUPPORTED`） |
| `PRIVILEGE_REQUIRED` | geometry 无法安全执行鼠标输入：显式要求管理员但当前非管理员，或微信进程已提权/无法确认提权状态（默认自动门禁，微信未提权时非管理员允许同完整性输入） |
| `OCR_UNAVAILABLE` | OCR helper/winsdk/语言不可用，无法核验界面内容 |
| `OCR_TIMEOUT` | OCR helper 超时（可重试） |
| `NOT_FOUND` / `METHOD_NOT_ALLOWED` | HTTP 404/405 响应体中的错误码（传输层） |

`uncertain` 状态永远禁止自动重试；`OCR_TIMEOUT`/`WINDOW_NOT_FOUND` 等白名单错误仅在
prepare 阶段有限重试；点击发表后只有「编辑器仍打开且按钮仍存在」才允许有限重试。

## 目录结构

```
desktop/
├─ __init__.py            包入口
├─ config.py              常量、错误码、配置、路径安全、脱敏
├─ window_locator.py      窗口/进程枚举、安装检测、交互桌面、RGB/PNG 截图（ctypes）
├─ wechat4_geometry.py    微信 4.x 坐标 profile、PIL/RGB 绿色按钮检测
├─ wechat_driver.py       WechatDriver 抽象 / RealWechatDriver（惰性 UIA）/ FakeWechatDriver
├─ geometry_driver.py     GeometryWechatDriver（opt-in 几何/像素/OCR/重试/删除）
├─ account_guard.py       交互桌面/进程/登录/账号/版本校验
├─ moments_editor.py      prepare / publish 编排
├─ moments_verifier.py    发布后核验（证据不足即 uncertain）
├─ ocr.py                 OcrProvider/WindowsOcrProvider/NullProvider + 中文规范化
├─ ocr/
│  └─ win_helper.py       DSH Python 3.12 + RapidOCR/winsdk OCR 辅助脚本（独立进程）
├─ server.py              HTTP 服务、token、路由、delete、单实例锁、CLI
├─ requirements.txt       无硬依赖；UIA/OCR 可选依赖说明
├─ README.md              本文件
└─ tests/                 unittest 测试与一键运行脚本
```

## 未完成项与风险

1. **真实发布已真机验收，真实删除仍未验收**：2026-10-25 第三档自动发表 E2E 完成 1 条
   （`docs/audit/AUTO_PUBLISH_LIVE_1_1_9.md`，任务 PUBLISHED / 尝试 VERIFIED），
   但只代表该微信版本与显示环境；**真实删除/回滚仍 NOT_TESTED**，不得把 Mock 删除测试写成真实删除已验证。
2. **控件测绘基线**：几何 profile 只对 4.1.10.27 的人工测绘负责；本机安装的是 4.1.15.13，
   `/wechat/status` 因此 `supported=false`，不会自动声称支持 4.1.15.13。
3. **入口验证仍是启发式**：几何驱动靠「长按相机 → 右键菜单 OCR/fallback」进入编辑器。
   1.1.9 起右键菜单可通过屏幕捕获看到，只有 OCR 定位不到时才用相对文本区的 (40,34) fallback；
   编辑器是否真正打开由 `_editor_visible` 再次 OCR 判定，未打开时同一 attempt 内重导航一次，
   仍失败才停止，不会发布错误内容。
4. **OCR 依赖环境**：需要 DSH Python 3.12 + `desktop/.vendor`（优先 RapidOCR，回退 winsdk）
   + 系统中文 OCR 语言包；系统 Python 3.11 不能加载这些 wheel（不影响单元测试）。
5. **wxid 不可读**：几何模式绝不猜账号，必须 `--trusted-account-source wechatagent`
   与 `--expected-account`；否则 `ACCOUNT_MISMATCH`。
6. **删除仅在已测绘首条区域生效**：为避免误删，匹配动态不在首条区域、匹配多条、确认按钮
   非词级匹配时一律 uncertain；真实删除对话框位置未验收。
7. **图片/可见范围**：几何模式仅支持纯文字 + PUBLIC；其他情况返回 `DESKTOP_UNSUPPORTED`。
8. **审批快照仅内存**：执行器重启后需重新 prepare；publish/delete 必须与 prepare 同一进程。
9. **token 文件 ACL**：受限环境下 `icacls` 可能失败（本机返回 5），按协议只告警不阻断；
   生产部署应确认 token 文件 ACL。
10. **HTTP 失败语义**：业务失败返回 HTTP 200（含超大 body 的 `BAD_REQUEST`）；如需 413 需协议同步修改。

## 可选依赖与本机 vendor

- `desktop/.vendor/`（本机验证用，不随源码发布）：pywin32/pywinauto/comtypes/winsdk，
  供 DSH Python 3.12 使用；UIA 驱动示例：

```bat
set PYTHONPATH=D:\dsh插插\dsh-moments-agent\desktop\.vendor
python desktop\server.py --port 18765 --token-file data\desktop-token.txt --mode PREPARE_ONLY
```

- OCR helper 由 `WindowsOcrProvider` 自动把 `desktop/.vendor` 加入子进程 `PYTHONPATH`，
  无需手动设置。
- 真实 UIA 4.x 控件树仍不可用（`descendants` 只有 `TitleBar`），所以默认 UIA 驱动的
  真实 prepare/publish 仍按设计拒绝（`ACCOUNT_MISMATCH` / `CLIENT_VERSION_UNSUPPORTED`）。

参考文档：[`../docs/audit/WECHAT4_CONTROL_MAP.md`](../docs/audit/WECHAT4_CONTROL_MAP.md)、
[`../docs/audit/VERIFICATION_ROUND4.md`](../docs/audit/VERIFICATION_ROUND4.md)、
[`../docs/audit/GEOMETRY_DPI_1_1_9.md`](../docs/audit/GEOMETRY_DPI_1_1_9.md)、
[`../docs/audit/AUTO_PUBLISH_LIVE_1_1_9.md`](../docs/audit/AUTO_PUBLISH_LIVE_1_1_9.md)、
[`../docs/architecture/desktop-executor-protocol.md`](../docs/architecture/desktop-executor-protocol.md)。
