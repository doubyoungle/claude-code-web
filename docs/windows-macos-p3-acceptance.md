# P3 跨平台验收矩阵

基线为整合分支的 `4954b6aa`。对照[初始审计](windows-bug-audit-20261228-125553.md)、[P0](windows-macos-p0-acceptance.md)、[P1](windows-macos-p1-acceptance.md)、[P2](windows-macos-p2-acceptance.md)。各行列出实际断言范围。Windows 的托管运行器和用户桌面分列于 [Windows 实机记录](windows-macos-p3-windows-validation.md)。

## 生产问题复核

| 编号 | 回归证据 | 适用范围 |
| --- | --- | --- |
| 1 | CLI 超时、取消、输出超限及子孙回收 | Windows 原生进程，脱离父进程的自定义包装器仍有局限 |
| 2 | 历史命令、长路径及检查点定位 | SDK 会话与转录夹具 |
| 3 | cwd 别名、项目归属、重复 ID 限制写入 | SDK 与路由 |
| 4 | HOME 与 USERPROFILE 冲突时的 MCP 和命令发现 | Node 主目录 |
| 5 | 配置链接、插件、资源与备份读取 | symlink 或 junction |
| 6 | 非 ASCII PATH、无效候选和回退 | Windows Shell |
| 7 | 相对链接、图片、延迟校验后切项目 | batch2 浏览器 |
| 8 | 反斜杠、UNC、编码、受限协议 | Markdown 解析和本地文件打开，真实 SMB 待验 |
| 9 | 前台任务、探测失败、断线重建、多标签关闭 | 进程夹具与 workspace 浏览器 |
| 10 | dontAsk 下 MCP 工具拒绝且不触发审批 | 权限策略 |
| 11 | 确认恢复独立超时、释放锁、关闭后重新核对 | 检查点与消息操作 |
| 12 | 输入两次回车、含中文路径的第三条规则、保存数组 | search-settings 浏览器 |
| 13 | 续聊命令复制及特殊字符引用 | batch2 与 PowerShell 单测 |
| 14 | @ 路径补全、空格与反斜杠 | 原生路径与浏览器 |
| 15 | 大小写重命名、只读保护、盘符根草稿、链接替换、Git 取消 | 按文件系统能力分别断言 |
| 16 | 路径身份、工作区隔离和大小写判断 | P1 两种 APFS 卷记录，本轮复跑本机默认卷 |
| 17 | 字面反斜杠上传、创建和移动 | POSIX，Windows 独立断言非法名拒绝 |
| 18 | 项目分组、路径缩写、POSIX 项目名 | display-path 和 batch2 |
| 19 | npm 原样传参、PATHEXT、危险参数拒绝 | 自定义 CMD 不支持的参数明确报错 |
| 20 | Watch 限流、断开、重连、审批快照 | 流测试和停止恢复 |
| 21 | 目录冷启动、失败重试、带参命令和自定义覆盖 | 命令发现与 p1 浏览器 |
| 22 | 附件失败保留、回执核对、防止覆盖新草稿、乱序列表与搜索 | send-recovery、p1 和 search-settings |

## 五类测试缺口

| 项目 | 验收方式 |
| --- | --- |
| T1 | 基线已补齐写入链接替换、Git 取消五阶段和 fsmonitor。P3-A 恢复并发版本、别名守卫、CLI 诊断与 T2。Git 尾空格仍限 POSIX。 |
| T2 | 直接运行锁文件指定的 SDK 平台 CLI。断言项目技能、用户命令、内建命令及未触发 SessionStart。缺失二进制会失败。 |
| T3 | 独立进程和 SDK 使用生产启动器。运行 `node scripts/claude-active-check.mjs --bundled`，验证同会话阻止、其他会话正常和退出恢复。 |
| T4 | 三平台执行类型检查、Lint、完整 Node 测试、生产构建、浏览器回归。桌面系统另外验证临时运行目录。 |
| T5 | 参考 pi-web 的生产构建和 Playwright 工作流，使用本机路径与临时 Git 仓库。十组覆盖 UI、消息操作、搜索设置、工作区、文件链接、导航、长对话、发送恢复、命令和停止。 |

## 复现与边界

在 30142 空闲且开发服务已停止时，依次运行 `npm ci --ignore-scripts`、`npm run typecheck`、`npm run lint`、`npm test`、T3、`npm run build`、`npx playwright install chromium --only-shell` 和 `npm run test:browser:ci`。浏览器入口自动启动隔离的生产服务器，端口占用时退出。保留原有 `npm run test:browser` 供已启动的本地服务和 Chrome 使用。

本地 macOS 共 284 项，268 通过，16 项 Windows 专用，0 失败。类型检查、Lint、生产构建、独立 CLI 2.1.358 本机版与 SDK 版回环测试、Chrome 和原生 WKWebView 预览通过。未使用付费模型。桌面验证止于临时运行目录，不生成正式安装包。真实 Windows 桌面验收完成前保留整合分支。

## 首轮回归后的修正

[真实 CLI 回归](https://github.com/doubyoungle/claude-code-web/actions/runs/52439650387) 发现单凭平台名称会漏判会话占用。[Linux 诊断](https://github.com/doubyoungle/claude-code-web/actions/runs/52441679051/job/162226001934) 确认需核对机器标识、PID 命名空间和进程启动时刻，Windows 需核对主机名。保留旧版平台标识和 macOS 启动时间检查。每个平台都必须通过真实 CLI 互通检查。该轮 Ubuntu 262 通过、21 跳过，Windows 275 通过、8 跳过，macOS 267 通过、16 跳过。各平台十组浏览器均通过。

macOS arm64 另用临时编译的启动器验证监听端口竞争、已有服务保护和连续 10 轮退出。保持终端事件流打开时，每轮约 8.4 秒，服务与 PTY 均退出。临时桌面验证覆盖实际 Node.js、原生模块、静态资源、两个页面入口、API 边界与终端命令输出。

## 最终自动化验收

[代码提交 0e4c9686 的三平台 CI](https://github.com/doubyoungle/claude-code-web/actions/runs/52444797192) 全部通过。上表 22 项与 T1 至 T5 在列出的自动化范围内通过。每个平台均完成独立 CLI 互通、TypeScript、ESLint、生产构建与十组 Chromium 检查。

| 平台 | Node 通过 / 总计 | 跳过 | 失败 | 桌面专项 |
| --- | --- | --- | --- | --- |
| [Windows x64](https://github.com/doubyoungle/claude-code-web/actions/runs/52444797192/job/162236346743) | 276 / 284 | 8 | 0 | 托盘生命周期、临时运行目录及原生终端通过 |
| [macOS](https://github.com/doubyoungle/claude-code-web/actions/runs/52444797192/job/162236347204) | 268 / 284 | 16 | 0 | 临时运行目录及原生终端通过 |
| [Ubuntu](https://github.com/doubyoungle/claude-code-web/actions/runs/52444797192/job/162236347228) | 263 / 284 | 21 | 0 | 无桌面打包目标 |

Windows 跳过 4 项 macOS 和 4 项 POSIX 专项。macOS 跳过 16 项 Windows 专项。Ubuntu 另跳过该环境不适用的卷与路径用例。真实用户环境、安装及桌面交互仍按独立记录验收。
