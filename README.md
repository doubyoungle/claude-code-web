# Douby Desk

Douby Desk 是独立开发的本机工作台。它调用你自行安装的 Claude Code CLI，使用 `@anthropic-ai/claude-agent-sdk` 读取会话并执行任务，默认监听 `127.0.0.1:30142`。本项目与 Anthropic 没有隶属或背书关系。

界面层保留了 pi-web 的布局、消息渲染、文件浏览器、Git Diff、终端、对话导航和响应式样式，但业务运行时、认证配置、会话存储与权限审批已全部改为 Claude Code 原生能力。项目不再安装或启动 Pi Agent。

## macOS 下载

**0.1.6 · Apple Silicon · macOS 14 及以上**
[下载 ZIP](https://github.com/doubyoungle/claude-code-web/releases/download/macos-v0.1.6/Douby-Desk-macos-arm64.zip) · [校验文件](https://github.com/doubyoungle/claude-code-web/releases/download/macos-v0.1.6/Douby-Desk-macos-arm64.zip.sha256) · [安装、首次打开与回退](packaging/macos/README.md)

解压后将 Douby Desk.app 拖到“应用程序”。应用使用临时签名，未使用 Apple Developer ID 签名，未公证。首次启动可能被 macOS 拦截。请先核验来源和文件摘要。旧版与新版使用相同端口，启动前请先退出旧版。

0.1.6 改进了项目切换和对话跳转，修复了部分回复、子代理状态、图片及搜索结果显示异常，以及浏览器保持工作台打开时后台服务退出超时的问题。升级前请先保存文件、结束任务与终端，并备份旧应用。详见[交互修复清单](docs/0.1.6-interaction-acceptance.md)及[本版 macOS 验收记录](docs/0.1.6-macos-release-acceptance.md)。

应用内含 Node.js 和 SDK，需自行安装 CLI，使用本人有权使用的服务。调用费用由你的服务提供方按现有账号和配置结算。此版本只提供 macOS arm64 下载。

## 从源码启动

要求 Node.js 22.19+、npm、Claude Code CLI，以及包含网关与认证配置的 `~/.claude/settings.json`。

```bash
npm ci --ignore-scripts
npm run dev
```

打开 [http://127.0.0.1:30142](http://127.0.0.1:30142) 。原有兼容地址 [http://127.0.0.1:30142/claude](http://127.0.0.1:30142/claude) 也可直接访问。`npm run dev:claude` 是等价的兼容命令。

端口约定如下。

| 服务                                    | 地址                     |
| --------------------------------------- | ------------------------ |
| Douby Desk（独立项目）                  | `http://127.0.0.1:30142` |
| 原版 pi-web（独立部署，不由此项目启动） | `http://127.0.0.1:30141` |

## 功能

- **Claude Code 原生会话**：共享 `~/.claude` 原生 Session ID 与会话文件，支持 CLI 续聊、实时同步、重命名、删除、分支和 Markdown/JSON 导出。支持置顶、归档、归档视图恢复与持久化整理。
- **全文搜索**：搜索用户消息、助手回复、工具调用参数与结果、会话标题及项目路径；结果会脱敏敏感片段，并可打开对应会话自动滚动定位和高亮消息或工具卡片。
- **设置中心**：可视化编辑 `~/.claude/settings.json` 的模型、Effort、权限规则、环境变量及完整高级 JSON。已识别的敏感字段在浏览器中只显示掩码，支持保留、替换或删除密钥，并用修订号防止覆盖外部修改。
- **消息操作**：编辑消息、重新生成、从指定用户或助手消息创建分支。重放始终创建新分支，不原地改写历史。
- **工具与审批**：Read、Glob、Grep、Agent、任务工具在信任项目中可用。可在启用工具后选择会话权限模式，逐次确认模式下 Bash、Edit、Write 需要单次审批；AskUserQuestion 支持选项与自定义回答。
- **文件检查点**：使用 Claude Code `enableFileCheckpointing` 和 `rewindFiles`，先 dry-run 预览并核对文件指纹，再确认回滚。
- **子代理与任务**：展示 Agent 运行、暂停、完成、失败和停止状态，递归展示嵌套工具卡片。任务进度面板汇总 TodoWrite、TaskCreate、TaskUpdate、TaskList、TaskGet。
- **工作区面板**：文件浏览器、文本编辑、上传、拖拽、图片/PDF/Markdown/HTML/Office 预览、Git Diff、内置终端。
- **输入能力**：实时上下文用量、模型与 Effort、Plan Mode、@ 文件引用、Slash 命令/技能菜单、附件粘贴/拖拽/上传。
- **并行后台任务**：不同会话可以并行运行；同一会话一次只接收一轮。刷新或切换会话后恢复任务视图与待审批。
- **独立启动**：根路径和 `/claude` 都渲染 Douby Desk；没有 Pi Agent 启动代码、会话读取器、RPC、认证提供方或模型目录服务。

## 安全边界

这是面向本机单用户开发环境的工作台，只绑定 `127.0.0.1`，不支持直接暴露到公网。启用工具前请确认项目可信。Claude 工具审批不能替代操作系统沙箱；CLI 的用户级 Hooks 或项目配置可能运行命令。模型认证沿用 Claude Code 本机配置。设置接口默认隐藏自定义环境变量、请求头和已识别的凭证。普通字符串中的非标准密钥可能无法识别，请勿分享完整设置视图。

检查点可能覆盖后续对已跟踪文件的修改，且不会自动提交 Git。手动文件编辑、终端命令等不受 Claude 工具审批控制。恢复前请保存重要工作。

## 验证

```bash
npm run typecheck
npm run lint
npm test
npm run build
```

浏览器回归需要启动本机开发服务及 Chrome：

```bash
npm run test:browser
```

部分 `scripts/claude-*.mjs` 会调用真实模型并产生费用，执行前请阅读 [使用说明](docs/usage.md#验证脚本)。

## 目录

- `app/page.tsx`、`app/claude/`：Douby Desk 入口与交互组件。
- `app/api/claude/`：会话、全文搜索、界面整理状态、脱敏设置、流式响应、审批、检查点、命令、任务与文件同步接口。
- `app/api/{cwd,file-index,files,git,html-preview,terminal}/`：右侧工作区面板所需的本地接口。
- `components/`、`hooks/`、`lib/`：保留并去耦合后的通用 UI 与本地能力。
- `scripts/claude-*`：Douby Desk 专项回归脚本。

更完整的使用和架构说明见 [docs/usage.md](docs/usage.md) 与 [docs/architecture.md](docs/architecture.md)。

## 许可证与来源

本项目保留原 pi-web 的 MIT 许可证与署名。界面与通用工作区能力源自 pi-web；Claude Code 集成、会话操作、检查点、任务与子代理运行时为本项目独立实现。详见 [NOTICE.md](NOTICE.md)。

### 会话与运行配置

默认沿用用户 settings.json 中的网关和令牌。应用不会把认证配置复制到浏览器。只有需要切换运行环境时，才在启动进程中设置以下变量。

| 变量 | 默认行为 | 其他选择 |
| --- | --- | --- |
| CLAUDE_WEB_AUTH | gateway，使用 ANTHROPIC_BASE_URL 和 ANTHROPIC_AUTH_TOKEN | native 交给 CLI 处理，apiKey 使用用户配置的 API Key。切换可能改变计费来源 |
| CLAUDE_CONFIG_DIR | ~/.claude | 指定配置及会话目录的绝对路径 |
| CLAUDE_WEB_CLI | 从 PATH 查找 claude | 指定 Claude Code 可执行文件的绝对路径 |

- 运行环境页展示配置来源、冲突提示和最近任务实际使用的模型、权限和工具。当前页面按会话记住选项。切换会话、分支重放和撤销信任时不会传递跳过权限检查的确认。
- 信任项目后可以选择编程、只读、CLI 原生或自定义工具。计划模式限制为只读工具。自定义和只读预设不加载 MCP。CLI Hooks 仍可能执行命令。
- Web 偏好只保存在浏览器内。模型能力由 CLI 在项目受信任后提供，探测失败时使用本地候选列表。页面获得焦点、保存设置或前台轮询时刷新运行信息，已启动的任务保持原配置。
- 输入 /auto-compact 会执行 /autocompact。历史回放对 SDK 过滤的本地命令输出按分支补读。无法验证会话日志路径时仅显示 SDK 返回的记录。JSON 导出保留原始记录，Markdown 导出使用整理后的文本。
