# Claude Code Web 使用说明

## 认证与启动

在包含 `~/.claude/settings.json` 的 macOS/Linux 本机开发环境中使用。配置中的 `env.ANTHROPIC_BASE_URL` 与 `env.ANTHROPIC_AUTH_TOKEN` 由 CLI 自己加载，浏览器不读取密钥。启动前可检查 `which claude`。

```bash
npm ci --ignore-scripts
npm run dev
```

打开 `http://127.0.0.1:30142/`。`/claude` 保留为兼容入口。`npm run dev:claude` 与 `npm run dev` 等价。本服务不监听 30141，也不会启动或修改原版 pi-web。

## 工作区

- 顶部可打开「文件」「Git Diff」「终端」。右侧面板可以拖动宽度、隐藏，文件浏览器支持搜索、上传、预览和文本编辑；Git 改动可逐文件查看差异；终端在当前项目目录启动本机 shell，支持多标签。
- 输入 `@` 搜索项目文件，方向键选择，Enter 或 Tab 插入。带空格的路径会自动加引号。
- 模型、Effort 默认跟随 CLI 与用户设置；选择只影响当前页面后续请求，不会写回 settings.json。上下文用量优先取 SDK 摘要，否则由最近模型请求估算，不代表账单。
- Plan Mode 需要先信任项目。计划模式传入 CLI 的 `plan` 权限，只提供 Read、Glob、Grep 和 AskUserQuestion；需要修改时请关闭 Plan 再发送。

## 工具、权限与审批

1. 新页面默认纯对话，不开放内置工具。选择项目目录后点击「启用工具」，核对路径并确认信任，才会加载用户、项目与本地 Claude Code 配置。
2. Read、Glob、Grep、Agent 与任务工具遵循 Claude Code 权限规则。Bash、Edit、Write 额外在 Web 端逐次审批；点击允许后仍会通过 CLI 自身权限检查。AskUserQuestion 可在审批卡片中回答。
3. 审批按顺序展示，单个请求等待五分钟，超时拒绝。后台任务可暂缓审批并切换会话，刷新后重新附加；侧栏或停止按钮可终止当前任务。已执行的写入或命令不会因中断自动撤销。
4. 工具输出最多展示 12 万字符，更长的内容会截断；审批参数不截断。Edit 卡片展示预期替换差异，不代替完整 Git Diff。

## 会话、消息操作与回滚

- 侧栏会话菜单支持重命名、完整历史分支、导出 Markdown/JSON、二次确认删除。删除会移除原生会话及其子代理记录，请谨慎操作。导出文件可能含代码、工具结果和附件。
- 每条用户消息支持「编辑」「分支」「代码回滚」；每轮助手最终回复支持「重新生成」「分支」。编辑与重新生成先创建新分支再重放，不修改原会话。历史附件未完整载入时禁止重放，仍可分支。
- 分支按 SDK 规则复制到所选消息为止（含该消息），但不会复制文件检查点。因此 fork 或重放后的新分支不能回滚旧分支的文件快照。
- 代码回滚使用原生文件检查点：dry-run 预览文件与增删统计，并计算文件状态指纹；确认时服务端再次检查，一致后才调用真实 `rewindFiles`。只对启用检查点后由 Claude Code 跟踪的文件生效。
- 回滚保留对话历史，不是 Git revert。它可能覆盖或删除后续修改，包括手动修改。符号链接、跨会话恢复或备份失败的文件会被保护性跳过，结果以服务端返回为准。

## 子代理和任务进度

- Agent 工具卡片展示运行、暂停、完成、失败、停止、调用次数、用量、深度和最近工具，展开后递归显示嵌套工具。
- 实时状态来自 `task_started`、`task_progress`、`task_updated`、`task_notification`。刷新后从 `subagents/agent-*.jsonl` 恢复嵌套工具卡片及持久化状态；不会恢复子代理完整文本回复。未开启周期性 AI 摘要推理，避免额外费用。
- 输入框上方任务面板汇总成功的 TodoWrite、TaskCreate、TaskUpdate、TaskList、TaskGet 结果。存在未完成任务时自动展开，可手动折叠。拒绝/失败更新不会推进状态；任务编号被新列表复用时会清空旧项。

## 全文搜索与归档整理

- 左侧搜索框输入至少 2 个字符会同时过滤会话并防抖查询全文。范围包含用户消息、助手回复、工具调用参数、工具结果、会话标题与项目路径。多词按 AND 匹配，默认只查普通会话；切入「已归档」后只查归档会话。
- 结果标记用户、Claude、工具、项目或标题来源，工具结果匹配使用 `tool_use_id` 定位对应工具卡片。片段过长会截取上下文，并隐藏常见 `sk-*`、GitHub token、Bearer token、`TOKEN=`、`API_KEY=` 等密钥模式。搜索片段仍可能含普通代码或业务文本，截图分享前请检查。
- 点击结果显示会话并滚动到对应消息或工具卡片，短暂高亮。标题和项目匹配只打开会话，不强行定位。
- 会话菜单支持置顶和归档。置顶优先排序于同一项目组内；归档会话从普通列表隐藏，可从「已归档」视图恢复。整理状态保存于 `~/.claude-web/ui-state.json`，不会改写 Claude Code 的会话文件。搜索输入框 Enter 打开第一条全文匹配，Escape 清空搜索。

## Claude Code 设置

- 点击顶部「设置」打开设置中心，读取和写入用户级 `~/.claude/settings.json`。资源管理中的 MCP 操作会通过 CLI 更新用户级 `~/.claude.json`。
- 常用表单提供模型、Effort、语言、输出风格、权限默认模式、allow/deny/ask/additionalDirectories 和 `env` 编辑；「完整 JSON」可编辑 Hooks、statusLine、modelSettings、插件、工作流等全部合法字段。
- 已识别的 token、secret、password、API key、credential、Authorization、Cookie 等密钥型字段在 GET/POST 响应和页面中都只显示 `••••••••`。保持掩码保存会保留原密钥；输入新值可替换，删除字段或环境变量行可清除密钥。不要把密钥直接嵌入普通命令或 URL 参数，这类字符串无法仅凭字段名识别。
- 保存使用文件修订号校验，外部修改导致修订变化时会返回冲突而不会覆盖。写入采用原子替换并保持原有文件权限，新文件默认 `0600`。
- 这些字段由 Claude Code CLI 读取并解释，修改只影响之后启动的 CLI 进程，不会热加载到运行中的任务。保存前请确认模型、Hooks、状态栏命令及权限规则的副作用。

## 附件和 Slash 命令

- 可粘贴图片、拖入文件或点击回形针。单次最多 10 个文件共 10 MiB；图片 PNG/JPEG/GIF/WebP 每张最多 5 MiB，文本/源码最多 512 KiB，另支持 PDF。文本附件以带文件名的文本块发送；图片和 PDF 以原生内容块发送，需要上游模型支持。
- 输入 `/` 打开菜单，方向键选择，Tab/Enter 补全。/new、/clear 新建空白视图；/resume 聚焦会话列表；/tasks 展开后台任务；/model、/effort、/context、/plan、/terminal、/help 提供本地控制。信任项目后还会读取 SDK 提供的命令、技能和自定义命令。

## 并行、同步和边界

- 不同会话可以并行，每个会话一次只运行一轮。后台任务由本服务进程持有，保留最近 30 个已结束会话状态；移除状态不删除会话。重启服务会丢失尚未完成的后台任务，已落盘内容仍可读取。
- 网页监听 `~/.claude/projects` 原生会话变化并合并外部 CLI 写入。外部 CLI 未落盘的逐字输出、交互式审批和系统级后台任务不在网页同步范围。不要同时在两个写入端修改同一会话。
- 工作区接口只允许在当前服务生命周期内经界面显式验证的项目根目录。服务仅绑定回环地址，不应转发到公网或局域网。手动终端、Git 操作和文本编辑不代表 Claude 工具授权。
- 完整设置中心、MCP/插件/Skills 管理界面和独立子代理会话面板尚未实现；后续路线见 [ROADMAP.md](ROADMAP.md)。

## 验证脚本

以下定向检查不调用模型：

```bash
npm run typecheck
npm run lint
npm test
```

浏览器回归需要 Chrome 和已启动的 30142 服务，使用模拟 API 或临时目录：

```bash
npm run test:browser
node scripts/claude-navigation-check.mjs
```

部分脚本会调用真实 Claude Code 并产生费用，在临时目录或本机历史留下测试会话。仅在确认配置与费用时按需执行：`claude-check`、`claude-web-check`、`claude-tools-check allow deny abort`、`claude-browser-tools`、`claude-question-check`、`claude-plan-check`、`claude-parallel-check`、`claude-sync-check`。

## 资源管理与恢复

选择「设置」中的「资源管理」。用户级 MCP 服务可通过 JSON 添加，移除将影响本机 CLI。信任项目后仍需单独授权服务，服务进程退出或配置改变后需重新确认。只授权你信任的服务，启动本地服务本身就可能执行命令。Plan 模式不加载这些服务。

Plugins 使用 CLI 的现有市场，使用 插件名@市场名 安装。Skills 管理用户目录中的 SKILL.md，归档会把文件改为 .bak 结尾。CLAUDE.md 编辑用户级记忆。Hooks 可添加命令或编辑 JSON，再应用到设置草稿并保存。权限规则位于常用设置。更改只影响后续任务。

设置保存前会备份已有 settings.json，也可手动备份并恢复。备份在 ~/.claude-web/settings-backups 内，包含原始凭证，仅限本人访问，请勿分享。备份不包含 MCP 注册、技能、记忆、插件文件或会话。

## 子代理与检查点

展开 Agent 卡片查看独立对话。只有可识别的运行中子任务提供独立停止或转后台操作，历史内容以 SDK 能读取的记录为准。检查点可按时间切换，确认回滚前核对当前文件和目标版本。差异预览最多检查前 12 个文件，每侧 96 KiB，跳过项目外路径、敏感文件与链接。无法显示差异的文件仍可能被 SDK 恢复，以预检清单为准。

## 搜索缓存和桌面应用

按需在 ~/.claude-web/search-v1 保存每个会话的字符组合筛选索引，按文件大小和修改时间更新。索引不保存完整正文，但可能反映词语特征，请按私有数据管理。清理索引后会在下次搜索时重建。单会话最多提取 2,000 个单元、共 200 万字符，单个单元最多 5 万字符；最多显示 100 个匹配，每会话最多 12 个正文匹配。

[macOS 安装包及菜单栏应用说明](../packaging/macos/README.md)。桌面和开发服务共用 30142，不能同时启动。
