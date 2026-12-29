# Windows / macOS 双平台 Bug 调查汇总

> 本文保留初次调查的复现条件。22 项问题与 5 类测试缺口的当前判定见 [P3 验收矩阵](windows-macos-p3-acceptance.md)。

- 生成时间：2026-12-28 12:55:53 (+08:00)
- 调查基线：分支 `fix/windows-baseline`，提交 `e51ac41a`
- 范围：双平台（Windows + macOS）兼容性 + 现有测试未覆盖的真实使用路径
- 方式：8 个只读调查子代理并行审计 + 本机（Windows 11，Node v24.19.0 / npm 11.17.0）复核；未修改业务代码，未调用真实模型，未改动真实用户配置
- 结论规模：去重后 22 项生产问题/风险 + 5 类测试与 CI 缺口

> **已排除一条误报**：有一个子代理报告称 `.cmd` 传 `--settings '{"disableAllHooks":true}'` 会被引号破坏；实测通过 `cliInvocation()` 直接调用 `.cmd` 夹具（Node 记录 argv JSON）复核：JSON、空格、内嵌引号均完整往返，**只有 `%VAR%` 会被 `cmd.exe` 展开**。该项已降级为第 19 项。

---

## 高优先级（确认度高、影响核心功能）

| # | 问题 | 平台 / 类型 | 证据与影响 |
| --- | --- | --- | --- |
| 1 | **`.cmd` 启动的 CLI 超时/停止只杀 `cmd.exe`，真实 Node 子进程继续运行** | Windows / 生产 | `lib/claude-spawn.mjs:5-14`、`lib/claude-probe.mjs:20-44`、`lib/claude-resources.ts:99-121`；3 个子代理独立复现。Stop、runtime/catalog/checkpoint/resource 超时后子进程仍存活，可能继续计费、写转录，并残留 busy marker 导致后续请求 409。修复方向：Windows 终止进程树（`taskkill /PID <pid> /T /F` 或 Job Object），并覆盖 `spawnClaudeCodeProcess`、`cliProcess`、`execFile` 路径 |
| 2 | **转录项目目录命名/路径规范化与 SDK 不一致** | Windows + macOS / 生产 | `lib/claude-history.ts:46-48`、`app/api/claude/checkpoint/history.ts:17-20,53-60`。① 长 cwd 的文件夹名按 SDK 规则应截断 200 字符 + hash，当前用朴素 `replace`；② macOS NFC 差异；③ `realpath(path) !== path` 直接丢弃：小写盘符、8.3 短路径、junction/symlink 的配置目录都会失效。影响 checkpoint 时间线/diff、本地命令输出恢复、搜索与导出；有带输出的复现 |
| 3 | **服务端用原始 `cwd` 字符串严格比较，与 realpath/SDK 记录路径冲突** | 双平台 / 生产 | `app/api/claude/route.ts:59-65,156,176`、`checkpoint/route.ts:99-102`、`checkpoint/history.ts:57-59`、`subagent/route.ts:42,54`、`session/route.ts:131`。macOS 的 `/tmp`→`/private/tmp`、Windows junction/8.3/大小写差异下：侧边栏能列出会话，发消息返回 404“会话与项目不匹配”，checkpoint 也失败。应统一用 `samePath()`/规范化 realpath |
| 4 | **剩余 `HOME` 优先路径与 `os.homedir()` 不一致** | Windows / 生产 | `lib/claude-mcp-sources.ts:17-21`、`lib/claude-resources.ts:30,103-109`、`app/api/claude/commands/catalog.ts:25`。实测从 Git Bash 启动（`HOME=/c/Users/...`）时：MCP 列表为空、plugins 操作返回 422、用户命令/skills 分类错误。应改用 `homedir()` / `claudeDir()` |
| 5 | **`~/.claude` 或 `CLAUDE_CONFIG_DIR` 为 symlink/junction 时用户资源全部失败** | 双平台 / 生产 | `lib/claude-resources.ts:42-64` 的 `safeDirectory()` 对链接目录直接报 400“目录不可为链接”；已复现 `CLAUDE.md` 读取和 skills 列表均失败。常见 dotfiles 管理、Windows junction 场景 |
| 6 | **Windows 终端 shell 定位把 `where.exe` 输出按 UTF-8 解码，非 ASCII 用户名路径被破坏** | Windows / 生产 | `lib/terminal-manager.ts:109-120,122-133`。实测 `where` 输出为 GBK/OEM 字节，解码成 `�` 后 `existsSync` 失败且不回落 `powershell.exe`；中文用户名或非 ASCII PATH 下终端启动失败。建议改用 `claude-env.mjs` 的 PATH/PATHEXT JS 扫描 |
| 7 | **主聊天 Markdown 的本地文件链接和相对图片没有接入 `cwd`/`onOpenFile`** | 双平台 / 生产 | `components/MessageView.tsx:62-85,158-168`、`app/claude/page.tsx:1042-1056`、`components/MarkdownBody.tsx:69-87,315-325`、`CommandOutput` 同样缺失。主聊天点击 `file` 链接不会在应用内打开，相对图片按应用源解析；目前只有 `FileViewer` 正确接线 |
| 8 | **Markdown 中反斜杠 Windows 路径（`C:\...`、UNC、`%5C`）链接/图片丢失 `href`/`src`** | Windows / 生产 | `lib/markdown.ts:696-708` 只匹配 `C:/`，`lib/markdown.ts:39-54` 净化器把 `C:` scheme 删掉；实测 `[b](C:\Users\me\file.ts)` 渲染成无 `href` 的 `<a>`，`![img](C:\...\a.png)` 无 `src`。需在 rehype/sanitize 之前归一化 |

---

## 中优先级（真实存在，范围较窄或可绕过）

| # | 问题 | 平台 / 类型 | 证据 |
| --- | --- | --- | --- |
| 9 | **终端生命周期多处问题**：① Windows `runsForegroundProgram()` 恒为 false，切到文件面板超过 120s 会把正在跑的 dev server 一起杀掉（`lib/terminal-manager.ts:49-50,150-157`）；② 过期/服务重启后点“重连”只会重复 GET 404，没有重建（`components/TerminalPanel.tsx:236-253,327-349`）；③ 终端 tab 状态用原始 `cwd` 字符串做 key，Windows 大小写/斜杠/junction 变化会丢 tab、残留旧 PTY（`app/claude/Panels.tsx:406-417`、`components/terminal-tab-state.ts:20-24`） | 双平台 / 生产 | 代码路径明确，有子代理复现编码问题；终端相关 3 项可合并成一个“终端会话可靠性”修复任务 |
| 10 | **`dontAsk`（不询问）模式仍会弹 MCP 工具审批** | 双平台 / 生产 | `app/api/claude/permissions.ts:79-104,126` 对所有非 strict 模式的 `mcp__*` 走 `ask()`；已复现 `approvalPrompts:1`，等待 5 分钟而不是立即拒绝 |
| 11 | **已确认的 checkpoint restore 仍受 30 秒预览计时器管辖** | 双平台 / 风险 | `app/api/claude/checkpoint/route.ts:128,157`；大改动集/slow disk 超时中断 rewind，可能留下部分恢复状态 |
| 12 | **设置页权限规则 textarea 每次输入都吞掉换行** | 双平台 / 生产 | `app/claude/Settings.tsx:254-260,609-627`；输入 `Read` 回车后换行立即被 filter 掉，无法逐行输入多条规则，只能粘贴或切 JSON |
| 13 | **“复制续聊命令”生成 POSIX 专用命令** | Windows / 生产 | `app/claude/page.tsx:1111-1118` + `lib/shell-words.ts:389-393`；输出 `cd -- 'C:\...' && claude --resume <id>`，PowerShell 5.1 不认 `&&`，cmd 不认单引号和 `cd --`；仅 pwsh 7 可用 |
| 14 | **Windows `@` 提及多处问题**：① 带空格/反斜杠路径用 `JSON.stringify` 转义导致反斜杠翻倍（`app/claude/ComposerTools.tsx:260-265`）；② `@~\`、`@.\`、`@..\` 不被识别为目录浏览（`lib/at-path.ts:29-39,55-62`、`lib/path-listing.ts:26-35`）；③ 从文件树“引用”文件夹后菜单不关闭且不加尾部空格（`components/FileExplorer.tsx:218-225`、`Panels.tsx:243-246`、`ComposerTools.tsx:256-269`） | Windows（③双平台）/ 生产 | 代码路径明确，涉及多个子代理交叉发现 |
| 15 | **Windows 文件/Git 边界问题合集**：① 大小写重命名后 Git diff 不可用（`lib/git-changes.ts:374-378,81-86,113,145-149`，Windows/macOS 大小写不敏感卷）；② 草稿/tab/脏确认/recovery/相对路径显示用大小写敏感 key，导致同一文件不同大小写出现双 tab、脏确认漏判、保存时把磁盘文件名改成请求的大小写（`lib/file-paths.ts:34-43`、`lib/file-drafts.ts:54-83`、`components/file-tab-state.ts:184-191`、`components/FileExplorer.tsx:1933-1936`、`lib/file-upload.ts:237-248,287`）；③ 非法字符 `<>"|?*` 和控制字符未在 Windows 名称校验中拒绝，报 500 并返回真实服务器路径（`lib/file-upload.ts:30-41`、`app/api/files/[...path]/route.ts:143-148`）；④ 只读属性目标覆盖/编辑报 `EPERM`，同样可能返回原始路径（`lib/file-upload.ts:226-247,278-290`、`lib/text-edit-write.ts:90`） | Windows 为主 / 生产 | 子代理均有探针复现；可拆成“Git case rename”“路径 key 规范化”“Windows 文件名/权限校验”三个任务 |
| 16 | **macOS 默认大小写不敏感卷被按大小写敏感处理** | macOS / 生产（代码路径） | `lib/path-security.ts:17-26`、`lib/paths.ts:72-81`、`lib/file-links.ts:148-155`、`lib/html-preview.ts:118-120` 只在 Windows 路径做折叠；macOS 上同一目录不同拼写会被 403/判不同路径。建议集中到统一 path-key helper，并按文件系统判定 |
| 17 | **POSIX 上合法的含反斜杠文件名被上传/管理拒绝** | macOS/Linux / 生产 | `lib/file-upload.ts:50-51,74-86`、`lib/file-manage.ts:43-49` 无条件拒绝 `\`；应仅在 win32 把反斜杠当分隔符 |
| 18 | **UI 路径显示 Windows 不友好**：侧边栏会话分组、欢迎卡片“当前项目”、`shortenPath`/`displayPathWithin` 均只按 `/` 处理 | Windows / 生产 | `app/claude/page.tsx:1364,1566`（实测显示完整 `C:\...`）、`lib/display-path.ts:6-20`（工具卡/终端标题不折叠成 `~\...`）；仓库已有 `projectNameOf()`/`getFileName()` 可复用 |
| 19 | **`cmd.exe` 参数 `%VAR%` 会被展开；`.ps1` 等非直接可执行 PATHEXT 命中后无法启动** | Windows / 边缘生产 | `lib/claude-probe.mjs:3-17`（已复核 `%PATH%` 被替换）、`lib/claude-env.mjs:12-27`（只识别 `.cmd/.bat`）；另外 UNC 路径作为 cwd 启动 cmd 会回退到 Windows 目录 |
| 20 | **Watch NDJSON 无背压、无 enqueue 异常隔离** | 双平台 / 生产风险 | `app/api/claude/watch/route.ts:22-30,42`、`observer.ts:94-105`；慢/挂起连接会无限堆积服务端内存，单个 `enqueue` 抛错可能中断其他客户端事件分发（终端 SSE 已有正确写法可参考） |
| 21 | **斜杠命令目录未就绪/失败时，带参数的 `/cmd arg` 绕过拦截** | 双平台 / 生产 | `app/claude/SlashCommands.tsx:64-71,139-152`；`query` 仅在整段输入无空格时计算，带参数时不校验 catalog 也不重写 bare skill |
| 22 | **低优先级 UI/状态小问题**：新建会话切换目录会丢失未发送附件；发送时在流完成前清空附件预览，失败不回滚（`app/claude/page.tsx:357,914-943`、`app/claude/Attachments.tsx:59-64`）；搜索 debounce 期间展示旧结果；`toLocaleLowerCase()` 在土耳其语等 locale 下搜索/高亮不一致（`lib/claude-search.ts:172,189,196,204`、`lib/claude-index.ts:9`） | 双平台 / 低 | 代码路径明确 |

---

## 测试与 CI 缺口（不是直接生产 bug，但掩盖了上面的问题）

1. **Windows 下有 12 个测试被静默跳过**：`claude-cli-runner.test.mjs`（全部）、`route-boundaries.test.mjs` 别名守卫、`cli-busy.test.mjs` 并发版本探测、`git/diff/cancellation.test.mjs`（C5 取消 5 阶段）、`git/diff/route.test.mjs` 尾随空格/fsmonitor 钩子、`files/write-route.test.mjs` 保存目录替换为链接；相关验收文档仍标“通过”，`docs/windows.md` 只写了 12 个跳过但没列清单。
2. **`commands/catalog.test.mjs` 用 `which claude` 作为 skip 条件**：Windows 必跳过，干净的 macOS CI 也跳过；它是命令/技能发现唯一端到端测试，且夹具用 POSIX `touch`、只设 `HOME`。
3. **辅助脚本未适配 `.cmd`**：`scripts/claude-check.mjs:26-40` 的 SDK `query` 未传 `spawnClaudeCodeProcess`；`scripts/claude-active-check.mjs:37` 直接 `spawn()` 且用 POSIX shebang 夹具，子 env 缺 `USERPROFILE`/`ComSpec`/`SystemRoot`；`docs/0.1.5-p3-cli.md` 仍把它们当验证命令，`docs/usage.md:5` 仍写 `which claude`。
4. **Windows CI 只跑 `npm test`**，没有 `typecheck`/`lint`/`build`；`docs/0.1.5-p3-acceptance.md:22` 仍写“九个定向测试”已过时。
5. **浏览器检查里 5/6 使用硬编码 POSIX `/tmp` cwd 的 mock**，只有 `claude-workspace-check.mjs` 用真实 Windows 路径；主聊天链接、设置权限规则、复制续聊命令、`@` 反斜杠路径等均无覆盖。

---

## 建议的修复优先级（供排期）

1. **先修 P0 前 4 项**：`.cmd` 进程树终止 → 转录目录/路径规范化（2、3 可合并成“路径规范化 helper + 全链路使用”）→ 剩余 `HOME` 一致性。
2. **再修用户体验明显且范围可控的项**：终端 shell 编码（6）、主聊天 Markdown 本地链接与 Windows 反斜杠链接（7、8）、设置权限规则换行（12）、复制续聊命令（13）、侧边栏项目名显示（18）。
3. **文件/Git 边界按需合并处理**：项 15 的 Git case rename、路径大小写 key、Windows 文件名/只读错误分开做更稳；项 16 macOS 大小写敏感问题需要单独在 macOS 上验证后动手。
4. **测试/CI 缺口**建议跟着对应 bug 修：每修一个就把对应跳过/仅 mock 的平台测试补上，再把 Windows CI 的 typecheck/lint/build 补齐。
