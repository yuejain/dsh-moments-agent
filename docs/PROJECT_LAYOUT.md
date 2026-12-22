# 项目目录与维护入口

| 位置 | 用途与清理边界 |
| --- | --- |
| `src/` / `dist/` | 插件源码 / 编译输出 |
| `client/` / `desktop/` | 客户端与桌面执行器 |
| `tests/`、各模块 `tests/`、`fixtures/` | 回归测试与合成素材，保留 |
| `config/`、`persona/`、`locale/` | 配置示例、人格、本地化 |
| `data/`、客户端本机配置 | 数据、令牌、运行状态，保留 |
| `scripts/` | 构建、签名、验证入口 |
| `.tmp/exe-build-env/` | 可复用构建环境，保留 |
| `.tmp/tidy-20261111/` | 本轮修改前备份、归档清单和验证日志 |
| `.tmp/` 其他内容 | 包含诊断证据及备份，不能整体视为可删除缓存 |
| `release/` | 历史和当前发布包、签名、校验记录，保留 |
| `docs/audit/` | 按日期保存的历史证据，不代表当前验收 |

## 当前开发状态

隐身模式的机制、启用方式、验证边界统一见 [QUIET-WINDOW-RELAY.md](QUIET-WINDOW-RELAY.md)。
Windows 客户端 1.2.8 内置桌面执行器。4.2.1.11 上的本机账号核验、后台滚动和公开文字发表已有真机记录。客户端生命周期与配置在 `client/executor.py`，画面识别在 `desktop/frame_ocr.py`，模型加载和推理在 `desktop/ocr_engine.py`。驱动在微信 4.2.0.13 上已实测独立朋友圈接力、双向滚动、两段文字准备及异常退出恢复。模式边界和本机证据见上方验收文档。

## 验证与大小检查

- 桌面：`python -X utf8 desktop/tests/run_tests.py`
- 客户端：`python -X utf8 -m unittest discover -s client/tests`
- 插件：`npm test`
- 文件大小：`npm run check:size`；传入文件路径可检查指定文件。
- 阈值为 20,000 字节，跳过依赖、构建产物、运行数据、锁文件和二进制。
- 当前无 Git 仓库，未安装提交钩子。以后可在 pre-commit 调用 `node scripts/check-file-size.mjs --staged`，该模式检查暂存内容。
- 已超标文件记录于 [整理报告](audit/TIDY_2026-11-11.md)，本轮不顺手拆分。

历史清理报告保留当时的结果；本轮采用移动归档，不表示释放磁盘空间。
