# Windows 运行与同步说明

**当前 Windows 端请从 [Windows 实机验收入口](windows-acceptance.md) 开始。** 按该页从最新 main 拉取，分别核验原 RC4 安装包和最新共享源码。下面是早期记录，历史分支、跳过数量、安装包和实机结果只适用于当时的版本。另见 [P3 验收矩阵](windows-macos-p3-acceptance.md) 和 [Windows 独立记录](windows-macos-p3-windows-validation.md)。

本文记录 2026-12-28 在 Windows 主机上对 claude-code-web 所做的基线修复、验证结果与待 macOS 侧确认的事项。同步方式：双方通过 Git 分支 `fix/windows-baseline` 同步，分支未合并前不要删除；macOS 侧验证后可按需合并到 `main`。

## Windows 运行步骤

环境：Node `>= 22.19.0`（本机验证使用 Node `v24.19.0`、npm `11.17.0`）。

```powershell
npm install
npm run dev
# 打开 http://127.0.0.1:30142/
```

检查命令：

```powershell
npm run typecheck
npm run lint
npm test
npm run build
npx playwright install chromium --only-shell
npm run test:browser:ci  # 构建后运行，需空闲 30142 端口，自动启停服务
# 另一种方式
npm run test:browser   # 需要本机 Chrome 与已启动的 dev server
```

注意：npm 11 安装时会提示 `node-pty`、`unrs-resolver` 安装脚本未自动执行（allow-scripts 策略）；本机实测 `require('node-pty')` 可正常加载，终端浏览器检查通过。若换机后终端不可用，先检查这两个包的安装脚本是否需要批准。

## 本次修复内容

| 提交 | 说明 |
| --- | --- |
| `b05d9d33` | 跨平台定位与启动 Claude CLI：Windows 用 `PATH` + `PATHEXT` 解析（支持 `.exe`、`.cmd`/`.bat`），为 SDK `query` 提供 `spawnClaudeCodeProcess`（`lib/claude-spawn.mjs`）以启动 `.cmd` shim；macOS/Linux 保持原 `which claude` 路径。`lib/claude-probe.mjs` 增加 `cliInvocation()` 处理 `.cmd` 参数转义 |
| `8ac159db` | 界面路径判断改为 `isAbsoluteProjectPath()`（POSIX 与 Windows 盘符/UNC 均接受），修复 Windows 下文件 / Git Diff / 终端 / 启用工具按钮及 `@` 文件索引被误禁用；`scripts/claude-workspace-check.mjs` 的终端命令在 Windows 用 `echo` |
| `62401da9` | 统一主目录语义：设置与 UI 状态使用 `os.homedir()`（Windows 用 `USERPROFILE`，macOS 用 `HOME`），移除 `claude-settings.ts` 对 `HOME` 的额外优先；settings / ui-state / resources / search 测试同时隔离 `HOME` 与 `USERPROFILE`，避免读写真实用户配置 |
| `5f22ba45` | 测试夹具 Windows 兼容：`app/api/files/[...path]/route.ts` 的 `FileManageError`/`TextEditError` 改为相对导入，避免 jiti 在 Windows 上产生两个模块实例；上传目录替换测试改在文件描述符关闭后执行 |
| `b9adc009` | Windows CI job 由 9 个路径测试扩展为全量 `npm test` |
| `afb2a673` | 新增独立的 `macos` CI job（typecheck / lint / test / build）；checkpoint 测试在 macOS 也优先使用 SDK 自带平台 CLI 夹具 |
| 本轮文档提交 | 新增 `docs/windows.md`（本文件） |

## Windows 验证记录

- `npm run typecheck`、`npm run lint`、`npm run build`：通过。
- `npm test`：203 个测试，191 通过，0 失败，12 跳过；运行前后真实 `~/.claude/settings.json` 与 `~/.claude-web/ui-state.json` 修改时间不变（隔离生效）。
- `npm run test:browser`：6 个脚本全部通过（ui、message-actions、search-settings、workspace、navigation、long）。
- 真实页面检查：`GET /api/claude` 返回 200，`version: 2.1.358`，默认 `cwd` 为 Windows 绝对路径，文件 / Git Diff / 终端 / 启用工具按钮可用。
- 真实模型端到端验证：在临时项目目录通过 `POST /api/claude` 发送一条最小提示词（不启用工具），返回 NDJSON 流（`reply: OK`），会话 ID 生成，`GET /api/claude?id=...` 返回 2 条消息（1 条 assistant），会话 `.jsonl` 正常写入 `~/.claude/projects`；验证后已清理临时项目目录及其临时会话目录。真实调用使用本机 `~/.claude/settings.json` 的网关配置，产生少量用量，仅此一次。

## CI 与 PR

- PR：<https://github.com/doubyoungle/claude-code-web/pull/1>（base `main`，head `fix/windows-baseline`）
- workflow：`.github/workflows/ci.yml`
  - `check`：`ubuntu-latest`，`npm ci --ignore-scripts` + typecheck / lint / test / build
  - `windows-paths`：`windows-latest`，`npm ci --ignore-scripts` + 全量 `npm test`
  - `macos`：`macos-latest`，`npm ci --ignore-scripts` + typecheck / lint / test / build

## 给 macOS 侧的同步 / 交接说明

1. 在 macOS 主机上拉取本分支：`git fetch origin && git switch fix/windows-baseline && git pull`。
2. 运行 `npm install`（或 `npm ci`），再跑 `npm run typecheck`、`npm run lint`、`npm test`、`npm run build`；需要浏览器检查时启动 dev server 后跑 `npm run test:browser`。
3. 本分支对 macOS 行为的影响点：
   - `lib/claude-env.mjs` 仅在 `process.platform === "win32"` 走新的 PATH/PATHEXT 解析，macOS 仍执行 `which claude`；
   - `lib/claude-probe.mjs` 的 `.cmd` 处理与 `lib/claude-spawn.mjs` 仅对 Windows 的 `.cmd`/`.bat` 生效，其他路径直接透传；
   - `isAbsoluteProjectPath()` 继续接受原来的 POSIX `/...` 绝对路径；
   - `homeDirectory()` 改用 `os.homedir()`，macOS 上默认读取 `$HOME`，与原先显式优先 `HOME` 的行为一致；
   - 测试继续使用 `HOME` 隔离，并额外设置 `USERPROFILE`（macOS 上不生效但也无副作用）。
4. 若 macOS 侧确认无误并合并到 `main`，再把合并结果同步回 Windows；在此之前 Windows 侧继续以 `fix/windows-baseline` 为工作分支。

## 第二批修复记录（2026-12-28 下午）

按审计报告 #7、#8、#12、#13、#14、#18 逐项修复，每个问题单独提交：

| 提交 | 编号 | 说明 |
| --- | --- | --- |
| `b6a28d0f` | #7 | 主聊天 Markdown 本地文件链接/相对图片接入 `cwd`/`onOpenFile`：`MessageView`、`CommandOutput` 透传，`app/claude/page.tsx` 通过 `fileRequest` 让右侧文件面板打开文件（含行号/页目标）；新增 `scripts/claude-batch2-check.mjs` 浏览器回归并纳入 `npm run test:browser` |
| `cb2e2369` | #8 | `lib/markdown.ts` 的 `normalizeMarkdownFileLink()` 把 `C:\...`、UNC `\\server\share\...`、`%5C` 编码路径及 `/C:/...` 归一化为 `file:///...`，在 rehype/sanitize 之前执行；新增 `app/claude/markdown-links.test.mjs` |
| `bd3917c8` | #12 | 权限规则 textarea 增加本地原始文本状态：输入换行不再被立即吞掉，失焦/保存时按行 trim 过滤；新增 `lib/permission-rules.ts` 与 `app/claude/permission-rules.test.mjs`，并扩展 `scripts/claude-search-settings-check.mjs` 实际键入换行验证 |
| `6b6ba07b` | #13 | `lib/shell-words.ts` 新增 `resumeCommand()`：浏览器在 Windows 生成 `Set-Location -LiteralPath '...'; claude --resume '...'`（PowerShell 5.1/7 兼容，单引号转义），macOS/Linux 保持原 `cd -- ... && claude --resume ...`；新增 `app/claude/resume-command.test.mjs` |
| `28c0cb6e` | #14 | Windows `@` 提及：路径引用改用普通双引号包裹（不再用 `JSON.stringify` 导致反斜杠翻倍）；`lib/at-path.ts` / `lib/path-listing.ts` 支持 Windows 相对反斜杠 `~\`、`.\`、`..\` 与反斜杠目录浏览，POSIX 反斜杠仍按字面量；文件树一次性引用文件夹（`insertMention`）会关闭菜单并补尾部空格；新增 `app/claude/at-path.test.mjs` |
| `3bdd5c96` | #18 | 侧边栏项目分组和欢迎卡片“当前项目”使用 `projectNameOf()` 显示文件夹名；`lib/display-path.ts` 的 `shortenPath()` 支持 `C:\Users\<user>` → `~`，`displayPathWithin()` 在 Windows 下忽略分隔符和大小写；新增 `app/claude/display-path.test.mjs` |

第二批本机验证（Windows，2026-12-28）：

- `npm run typecheck`、`npm run lint`、`npm run build`：通过
- `npm test`：221 个测试，209 通过，0 失败，12 跳过（新增 10 个单测）
- `npm run test:browser`：7 个浏览器脚本全部通过（新增 `claude-batch2-check.mjs`，覆盖聊天本地/反斜杠链接、相对图片、续聊命令、Windows `@` 反斜杠路径与引号插入、项目分组名称；`claude-search-settings-check.mjs` 覆盖权限规则换行输入）
- Windows CI job 仍为 typecheck + lint + 全量测试 + build；macOS/Ubuntu job 不变

## 第三批修复记录（2026-12-28 傍晚）

按审计报告 #15、#9、#10、#11 修复；每个问题单独提交：

| 提交 | 编号 | 说明 |
| --- | --- | --- |
| `7f2c96f5` | #15 | **Windows 文件/Git 数据安全**：① Git 在 win32 使用 `:(literal,icase)` pathspec、大小写不敏感路径匹配，修复 `core.ignorecase` 下仅大小写重命名（磁盘 `foo.txt` / 索引 `Foo.txt`）diff 找不到的问题；② 新增 `filePathKey()` / `sameFilePath()` / `isFilePathWithin()`（仅 Windows 风格路径折叠大小写与分隔符，POSIX 保持大小写敏感），统一草稿、恢复、文件 tab id、脏确认、Git 变更 tree、相对路径显示；保存/覆盖时用 `existingEntryPath()` 保留磁盘现有文件名大小写，不再被请求路径改大小写；③ `unsafeWindowsName()` 增加 `<>"|?*` 与控制字符校验（400，不落盘），新增 `fileOperationMessage()/fileOperationStatus()` 清理 errno 中的服务器绝对路径（读写/管理/上传/GET 全部改用），Windows 只读目标覆盖/保存返回干净的 `File is read-only` / 403 且不修改原文件；④ 修掉 Windows 跳过的 `files/write-route` 文件夹链接替换测试（win32 用 junction）、`git diff` 取消测试（改为拦截 `execFile`，不再依赖 PATH shell 脚本）、fsmonitor 钩子测试（改为 Node 命令钩子） |
| `ab709bb6` | #9 | **终端生命周期**：① `lib/terminal-manager.ts` 在 Windows 清理前用 PowerShell CIM 查询 shell 的存活子进程（排除 `conhost.exe` / `OpenConsole.exe`），有占用则保留并重新计时 120 秒；Linux/macOS 仍走原 `tpgid` 逻辑，替换 `terminalChecks` 单测；② `TerminalPanel` 通过 `terminalStartMode()` 区分恢复与重连：恢复的 tab 首次仍 GET 旧终端，重连（`reconnectKey > 0`）改为 POST `/api/terminal` 让服务端按原 id 复用或重建，修复 GET 404/missing 死循环；③ `terminal-tab-state` 增加 `terminalCwdKey()/terminalStorageKey()`，Panels 的 sessionStorage key、tab cwd、`nextTerminalNumber()` 比较统一规范化（Windows 大小写/斜杠，POSIX 不变）；浏览器检查补充“重连走 POST 不再 GET 404” |
| `16d63b3b` | #10 | **`dontAsk` 下 MCP 审批**：`permissions.ts` 的 PreToolUse 在 `dontAsk` 遇到 `mcp__*` 直接放行给 CLI/`canUseTool`，不再调用 `ask()` 弹审批；未预先允许的调用仍由 `canUseTool` 立即 deny（`AskUserQuestion` 保持例外，继续询问）；其他权限模式仍弹 MCP 审批，均有单测 |
| `a7c9cb6d` | #11 | **checkpoint restore 超时**：`checkpoint/route.ts` 的 preview/timeline 以及 restore 的指纹确认前预览阶段仍为 30 秒；指纹确认通过、真正 `rewindFiles()` 前切换到独立 5 分钟超时；`finally` 清计时器并释放 `registry.active` 会话锁；新增 `checkpoint/timeouts.ts` 可替换对象与短超时注入测试（验证 restore 不被 30 秒边界误杀、自身超时仍释放锁、确认前仍受短超时约束） |

第三批本机验证（Windows，2026-12-28 傍晚）：

- `npm run typecheck`、`npm run lint`、`npm run build`：通过
- `npm test`：242 个测试，237 通过，0 失败，**5 跳过**（此前 12 个；本批修掉 `files/write-route` 链接替换、`git diff/cancellation` 5 阶段、`git diff` fsmonitor 钩子共 7 个 Windows 跳过项；剩余 5 个：`commands/catalog.test.mjs` 因 `which claude` 跳过 2 个、`route-boundaries.test.mjs` 别名守卫 1 个、`git diff` 尾随空格 1 个、`claude-cli-runner` 1 个，留第四批）
- `npm run test:browser`：7 个浏览器脚本全部通过（含 `claude-workspace-check.mjs` 新增的真实终端重连 POST 回归）
- 本批未重复发起真实模型调用；未修改真实 `~/.claude/settings.json` / `~/.claude-web/ui-state.json`；macOS 的 #16（大小写不敏感卷）与 #17（POSIX 反斜杠文件名）仍按约定留待 macOS 侧验证，未在本批改变 macOS 现有行为

## Windows 桌面包与安装器（2026-12-28 晚）

在 `packaging/windows/` 新增与 macOS 托盘版对等的 Windows 打包方案（`npm run package:win`）：

- 自带 Node.js 24.24.0（x64 / arm64 固定 SHA-256）、Next.js standalone 生产运行时代码、`@anthropic-ai/claude-agent-sdk` JS 包与 `node-pty` 对应 Windows 架构的 prebuild；不内置 Claude Code CLI，也不打包任何用户 Claude 配置、认证、会话或 `.env`。
- 托盘启动器 `Claude Code Web.exe` 用 Windows 自带的 .NET Framework 4.8 `csc.exe` 编译（WinForms，无额外运行时依赖），负责单实例、端口检测、启动内置 `node.exe server.js`、打开 `http://127.0.0.1:30142/`、托盘菜单（打开/复制地址/日志/启停/登录启动/退出）、日志写入 `%LOCALAPPDATA%\Claude Code Web\Logs\server.log`，并用 Job Object 在启动器退出或被结束时杀掉内置 Node 及其子进程。
- 使用 Inno Setup 7 生成安装包（默认安装到 `%LOCALAPPDATA%\Programs\Claude Code Web`，无需管理员权限，开始菜单/可选桌面快捷方式/卸载程序），同时用 7z 生成便携 zip。脚本会先构建 `CLAUDE_DESKTOP_BUILD=1` 的 standalone 输出，并自动运行 `packaging/windows/smoke.mjs`。
- 本机验证：`npm run package:win` 成功；产物为 `build/windows/Claude-Code-Web-Setup-0.1.4-x64.exe`（约 38.5 MB）和 `Claude-Code-Web-0.1.4-x64-portable.zip`（约 54.8 MB）；`smoke.mjs` 验证打包运行时首页、静态资源、`/claude` 路由与 API 访问边界；`lifecycle.mjs`（对 staged 与静默安装后的目录各跑一次）验证托盘启动器能启动内置服务、以及强杀启动器后内置 Node 随 Job Object 退出；静默安装/卸载流程通过（安装到临时目录后卸载可完全清理目录）；隔离 profile 下 `GET /api/claude` 返回 200 且默认 cwd 指向隔离用户目录。
- 使用说明与构建步骤见 `packaging/windows/README.md`。安装包未做代码签名，仅用于本机实机测试；使用者需自行准备可用的 Claude Code CLI（PATH / `%APPDATA%\npm` / scoop shims）和 `~/.claude/settings.json`。

## 模型输出 DSML 泄漏修复（2026-12-28）

- 背景：会话 `717d508c-f181-4a76-a41e-3658913559de` 的最后一条回答在原始记录中是正常 UTF-8，但模型（`opencode-go/deepseek-v4.1-flash` 经 magpie）把 DeepSeek 的原始 DSML 工具调用文本当作普通 `text` 返回，Claude Code 以 `end_turn` 记录，界面原样显示导致看起来像乱码。
- 修复：新增 `lib/model-output.mjs` 的 `sanitizeAssistantText()`，仅处理助手消息、且只替换 Markdown 代码块/行内代码之外的原始 DSML 工具调用块，将其变成“模型返回了无法解析的 DSML 工具调用（Read、Glob），这些调用没有执行。请重试，或切换模型。”的可读提示；保留故障前后的正常文字、用户消息和代码示例。
- 接入位置：`app/api/claude/messages.ts`（历史会话与实时 transcript 入库前清洗）、`app/claude/page.tsx`（实时流式/后台任务快照渲染前清洗）、`components/MessageView.tsx`（复制与渲染兜底）、`lib/claude-search.ts`（避免搜索索引/摘要露出原始标签）。
- 验证：新增 `app/api/claude/model-output.test.mjs` 覆盖完整泄漏、截断泄漏、代码示例保护、仅清洗助手消息；扩展 `scripts/claude-ui-check.mjs` 覆盖历史与流式 DSML 不再显示原始标签。`npm test` 246 个测试 / 241 通过 / 0 失败 / 5 跳过；`npm run typecheck`、`npm run lint`、`npm run build` 通过；`npm run test:browser` 7 个脚本全部通过。
- 说明：这是显示与上下文层面的防御性修复；根因仍在 DeepSeek 模型/代理的工具调用协议解析，无法由 Web 端完全消除，因此遇到提示时应重试或切换模型。

## 范围说明

- 当前范围是 Windows 上运行 Web 版（`npm run dev` / `npm start` + 浏览器访问）以及 `packaging/windows/` 的桌面安装包；macOS 桌面壳仍在 `packaging/macos/`。两个平台的打包互不影响，Windows 打包不改变现有开发/生产启动方式。
