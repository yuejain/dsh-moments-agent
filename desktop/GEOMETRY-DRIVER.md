# 几何驱动与安全边界

[返回总览](./README.md)

## 微信 4.x 几何驱动（opt-in）

### 为什么需要它

微信 4.x 的 Qt 窗口不暴露可用 UIA 控件树（第二轮实测 `descendants` 只有 `TitleBar`），
因此几何模式改用「窗口内相对坐标 + 绿色按钮像素检测 + OCR 交互结果验证」。
坐标测绘与第四轮验证记录见 [`../docs/audit/WECHAT4_CONTROL_MAP.md`](../docs/audit/WECHAT4_CONTROL_MAP.md)
与 [`../docs/audit/VERIFICATION_ROUND4.md`](../docs/audit/VERIFICATION_ROUND4.md)。

### 流程与安全约束

1. **prepare**：检查交互桌面/进程/登录/账号/管理员门禁（默认按微信进程提权状态自动判断）
   → `SetForegroundWindow` 置前 → **物理像素归一化为 1200×900**（连续两次校验尺寸、并确认在工作区内）
   → 点击「发现→朋友圈」→ 长按相机 ≥900ms 进入纯文字编辑器 → 右键文本区，**屏幕 OCR** 查找「粘贴」菜单项
   （找不到时使用**相对文本区**的 (40,34) 安全 fallback 偏移，不盲点全局坐标）→ 点击粘贴 → 屏幕 OCR 读回正文；
   编辑器与右键菜单是独立顶层窗口：屏幕捕获前必须确认微信在前台，否则 `WINDOW_BLOCKED`；
   首次屏幕 OCR 未看到编辑器时自动重新导航+长按一次；最多 3 次总尝试，只重试
   `WINDOW_NOT_FOUND` / `WINDOW_BLOCKED` / `OCR_TIMEOUT` 白名单错误。
2. **publish**：屏幕捕获重新 OCR 校验正文（微信不在前台即 `WINDOW_BLOCKED`，不点击）
   → `detect_publish_button_rgb` 检测绿色「发表」按钮；
   **检测不到时禁止点击** → 点击 → 等待 → 截图 + OCR 判断状态：
   - 编辑器关闭 → 进入核验；
   - 错误 toast（“文字未发送/发送失败”等）→ 立即 `UNCERTAIN`，禁止二次点击；
   - 仍无法确认 → `UNCERTAIN`；
   - 只有「编辑器仍打开且按钮仍存在」才允许最多 `--max-publish-click-retries` 次有限重试。
3. **verify**：发布后截图 + OCR，匹配审批正文的规范化片段；出现错误 toast、匹配不到正文、
   证据截图缺失时返回 `verified=false`，由上层转成 `uncertain=true`，禁止自动重试。
4. **delete/回滚**：仅 geometry 模式；OCR 在朋友圈定位匹配正文 → 只允许已测绘的首条动态区域 →
   hover 后点击删除图标 → OCR 确认对话框里出现**词级完全匹配**的「删除」按钮才点击 →
   再次截图/OCR 确认正文消失；匹配不到、多条匹配、区域未知、确认按钮缺失或正文仍存在时返回 uncertain，杜绝误删。
5. **限制**：几何模式仅支持**纯文字 + PUBLIC**；图片和 PRIVATE/PARTIAL 明确返回
   `DESKTOP_UNSUPPORTED`，不做猜测。OCR 不可用/超时时返回 `OCR_UNAVAILABLE` / `OCR_TIMEOUT`。

### OCR 架构

- `desktop/ocr.py`：`OcrProvider` 抽象 + `WindowsOcrProvider`（subprocess 调 helper，超时/错误归一化）
  + `NullProvider`；中文 OCR 空格规范化、`contains_expected_text`、`locate_token`、错误 toast 识别。
- `desktop/ocr/win_helper.py`：必须在 **DSH Python 3.12 + `desktop/.vendor`** 下运行；
  输入图片路径，输出 UTF-8 JSON（`text/lines/words` 带 bbox）。优先 RapidOCR
  （`rapidocr_onnxruntime`，中文准确率更高），失败回退 Windows.Media.Ocr（winsdk）；
  两者都不可用时输出 `{"ok": false, "errorCode": "OCR_UNAVAILABLE", ...}`，不伪造成功。
- 默认自动探测 DSH Python；也可 `--ocr-python` 指定。
- 几何 OCR 临时截图写在配置的 `screenshot-dir` 下并在识别后删除；发布证据保留在同一目录。

### 状态字段

`GET /wechat/status` 在协议字段之外新增：

| 字段 | 含义 |
| --- | --- |
| `driver` | `uia` / `geometry` / `fake`（测试） |
| `ocrAvailable` | OCR helper 是否可用（惰性探测并缓存） |
| `maxRetries` | 几何发表点击重试上限 |
| `adminPrivilege` | 当前进程是否具备管理员权限 |
| `geometryRequireAdmin` | 是否强制要求管理员（`--geometry-require-admin`） |
| `processDpiAwareness` | 进程实际生效的 DPI 感知模式（`per-monitor-v2` 等） |
| `windowNormalization` | `enabled`、`mode="physical-pixels"`、`windowSize=[1200,900]`、`lastResult`（最近一次归一化计划/实际矩形） |

## 安全边界

- 只绑定 `127.0.0.1`；拒绝 `0.0.0.0`、局域网、公网。
- token 至少 32 字符，恒定时间比较；错误响应绝不回显 token。
- 请求体上限 8 MiB；非 JSON、字段类型/长度非法一律 `BAD_REQUEST`。
- 资产路径与截图路径必须位于配置根目录内；拒绝 `..` 逃逸、绝对路径越界、
  符号链接/目录联接（reparse point）、NTFS 备用数据流（ADS）。
- 默认 `PREPARE_ONLY`：`POST /moments/publish` 直接返回 `PUBLISH_MODE_DISABLED`。
  几何模式还要求 `--geometry-allow-publish`，三重条件缺一不可，任何调用路径都不绕过
  `config.effective_allow_publish`。
- 非管理员不再一律拒绝：默认按微信进程提权状态自动门禁（微信未提权 → 同完整性输入可执行；
  微信已提权或无法确认、或显式 `--geometry-require-admin` → `PRIVILEGE_REQUIRED`）；
  OCR 不可用 → `OCR_UNAVAILABLE`；屏幕捕获前发现微信不在前台 → `WINDOW_BLOCKED`；绝不降级为盲点。
- publish 前重新读取编辑器正文与图片数量，与 prepare 快照比对；不一致返回 `CONTENT_CHANGED`，**不点击**。
- 点击后无法确认 → `submitted=true, uncertain=true, errorCode=UNCERTAIN`，**禁止自动重试**。
- 删除只在 attempt 已发表、哈希/账号/正文匹配、OCR 唯一匹配首条动态且确认对话框词级匹配时执行。
- 不进行 DLL 注入、不逆向未公开协议、不读写微信数据库、不绕过客户端风控；
  不进行键盘注入（Ctrl+V 被微信 4.x 拦截），只使用受限鼠标事件 + 剪贴板。
- 日志脱敏：不记录 token、正文、请求体；文件/素材路径只记录必要标识。
