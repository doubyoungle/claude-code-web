# Windows 与 macOS 整合 P0 验收

基线为 `fix/windows-baseline` 的 `5d2b90f3`，整合分支为 `integration/windows-macos`。编号对应 [双平台问题清单](windows-bug-audit-20261228-125553.md) 和合并前独立审查。参考 pi-web 的 `b23d9973`，重点对照 AppShell 的工作区切换、文件打开、路径处理和 Markdown 解析。没有引入 Pi 服务或依赖。上游没有 DSML 专用处理，Windows 原始目标也需在 Markdown 转义前单独处理。

| 项目 | 修复前的失败样本 | 修复与验收 |
| --- | --- | --- |
| P0-1 · #7 | 点击 A 的文件链接后切换 B，B 的文件树下仍出现 A 的正文。旧生产构建浏览器断言实际 1，预期 0 | 通过。请求绑定项目和会话，切换时舍弃，消费时按请求身份清除。claude-batch2-check.mjs 验证延迟目录校验、A/B/A 切换、无旧正文和新点击仍可打开。 |
| P0-2 · DSML | 缩进代码、引用内围栏、跨行代码和未知标签误替换，未闭合标签吞掉后文，历史原文不可取回 | 通过。保留助手原始文本，显示和搜索按 Markdown 代码范围与协议结构处理。model-output.test.mjs 验证代码、普通正文、未知标签、截断、用户和搜索结果。claude-ui-check.mjs 验证历史与分段流输出的提示、展开和逐字复制。 |
| P0-3 · #15 | C:/ 下恢复草稿列表为空，文件相对路径退化成绝对路径 | 通过。识别盘符并生成比较键后再裁尾斜杠。file-drafts.test.mjs 和 file-paths.test.mjs 覆盖盘符大小写、两种分隔符及不同卷隔离。 |
| P0-4 · #8 | 实际 Markdown 渲染后 UNC 指向项目子目录，反斜杠加下划线导致链接失效 | 通过。解析目标时保留原始 Windows 分隔符。markdown-targets.test.mjs 经 ReactMarkdown、净化和目标解析，核对链接、图片、引用定义、Unicode 和 localhost 主机、行号、页码、编码、普通 URL 和受限协议。 |
| P0-5 · #14、#18 | POSIX 项目名被截短，尾反斜杠被当成目录，带引号文件名引用损坏 | 通过。按路径语法处理项目名和引用，保留 Windows 单反斜杠。at-path.test.mjs、display-path.test.mjs 及 Chrome 实际目录名与带引号文件名覆盖这些场景。 |
| P0-6 · #12、T5 | 原脚本在 Mac 按 Control+A 后输入得到 Read、WriteRead 两行 | 通过。改用 selectText()，保留真实回车、保存和两条独立规则断言。上述新增样本已接入现有测试入口。 |

## 验证范围

- macOS 本地使用 Node 26、Chrome、原生 WKWebView 和 127.0.0.1 的 30142 端口。npm test 共 258 项，246 通过，12 个 Windows 专用用例跳过。非增量 TypeScript、ESLint、Swift 类型检查、生产构建、git diff --check 通过。
- 使用隔离配置和测试会话。独立 Claude CLI 2.1.358 在回环模拟服务上验证同会话禁发、其他会话可用及停止后恢复。未调用付费模型。
- DSML 仅在疑似协议内容上检查 Markdown 边界。复杂 Markdown 超过 100,000 字符或解析失败时保留原文。该界面处理无法使上游未执行的工具调用生效。历史中原本就缺少的文本无法恢复。
- Windows 盘符和 UNC 的本地验证使用路径与渲染样本，不访问网络共享。含空格的 Markdown 目标推荐用尖括号包裹。P1 的 APFS 大小写身份、POSIX 上传与管理，P2 的 Windows 桌面进程生命周期仍另行验收。
- 最终生产构建通过原样 npm run test:browser 七组脚本及 P1、停止恢复、静态预览、Chrome 与原生 WKWebView 资源检查。长会话 1,000 条历史消息在输入期间 DOM 变更和移除均为零。预览脚本有既有 Node 模块类型推断警告。settings.json 和 ui-state.json 校验值前后一致。
