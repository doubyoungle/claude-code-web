# Windows 10/11 实机验收入口

更新于 2026-12-30。Windows 端请先读本页，再读当前工作树的 [AGENTS.md](../AGENTS.md)。当前有两条独立的验收任务。**RC4 安装版和最新 main 各自记录，不互相继承通过项。** 本轮未生成 Windows 0.1.6 安装包。

| 验收对象 | 来源及用途 | 本轮 Windows 桌面实机状态 |
|---|---|---|
| A · 已有 0.1.5 RC4 x64 | 固定安装器，构建提交 `ca2d6bc3`，冻结分支 `integration/terminal-detach-rc3@3fc098d8`。核对旧版安装、进程和原机风险 | W01–W20、D01–D05 待验 |
| B · 最新共享源码 | 从 `origin/main` 读取实际 SHA，须包含 [交互补修 23a030db](https://github.com/doubyoungle/claude-code-web/commit/23a030dbcabfcfe66743b375e205f5785bd23265)。核对新代码与 Windows 桌面运行时 | B01–B07 待验 |
| 后续 Windows 安装包 | 待生成后另记安装包 SHA-256、版本、构建 SHA。需复查名称、升级标识、目录、快捷方式和登录启动 | 未生成，不能勾选 |

[旧安装版操作细则](0.1.5-rc4-windows-handoff.agent.md)保留当时的分支描述。现在冻结点已是 main 祖先。不要再次合并 RC4，也不要把共享代码回填到冻结分支。项目产品名现为 Douby Desk，旧 Windows 安装器和托盘名称仍为 Claude Code Web。

## 1. 从新主机开始

使用普通用户的 PowerShell。需要 Git、Node.js 26 x64 和 npm。当前项目目录可能有未提交工作，推荐新建独立目录。使用部分克隆保留提交历史，便于读取 RC4 的固定脚本。

```powershell
$repo = Join-Path $HOME ('douby-windows-' + (Get-Date -Format 'yyyyMMdd-HHmmss'))
git clone --filter=blob:none --single-branch --branch main https://github.com/doubyoungle/claude-code-web.git $repo
if ($LASTEXITCODE) { throw 'Clone failed' }
Set-Location -LiteralPath $repo
git status --short --branch
git rev-parse HEAD
Get-Content -Encoding UTF8 .\docs\windows-acceptance.md
```

已有仓库可用下列命令。若有本地修改、分叉、其他工作树正在使用 main，保留现场并改用上面的独立目录。浅克隆缺少历史时可在干净的独立仓库运行 `git fetch --unshallow origin`。

```powershell
git remote get-url origin
git status --short --branch
git worktree list
if ($LASTEXITCODE -or (git status --porcelain)) { throw 'Check repository and preserve local work' }
git fetch --no-tags origin main
if ($LASTEXITCODE) { throw 'Fetch failed' }
git switch main
if ($LASTEXITCODE) { throw 'Use a separate checkout' }
git merge --ff-only origin/main
if ($LASTEXITCODE -or ((git rev-parse HEAD) -ne (git rev-parse origin/main))) { throw 'Use a separate checkout' }
Get-Content -Encoding UTF8 .\docs\windows-acceptance.md
```

确认 origin 是 `doubyoungle/claude-code-web`，在仓库根目录记录本轮 SHA。后续报告写到独立验证分支，整个验收过程中保持该 SHA 不变。

```powershell
$tested = git rev-parse HEAD
git merge-base --is-ancestor 23a030dbcabfcfe66743b375e205f5785bd23265 $tested
if ($LASTEXITCODE) { throw 'Check main, its history and the current plan' }
git switch -c ("validation/windows-" + (Get-Date -Format "yyyyMMdd-HHmmss"))
if ($LASTEXITCODE) { throw 'Cannot create validation branch' }
git rev-parse HEAD
node --version
npm.cmd --version
Get-Command powershell.exe,pwsh.exe,claude -ErrorAction SilentlyContinue | Select-Object Name,CommandType
Get-NetTCPConnection -LocalPort 30142 -State Listen -ErrorAction SilentlyContinue | Select-Object LocalAddress,OwningProcess
```

- 每次只允许一个受测实例监听 127.0.0.1 的 30142。先核实托盘、监听 PID、程序目录和创建时间。有活跃任务、终端、未保存文件或不明进程时保留现场，停止相关步骤。30141 不参与测试。
- 沿用现有认证、供应商、权限和计费。配置只在本机比对摘要，报告只写是否一致。真实模型 W12–W14 须接受费用后在独立目录和会话执行。其余优先使用离线夹具。未准备好 CLI 或未授权真实调用时标待验。
- 不修改防护、执行策略或系统睡眠设置，不添加排除项。杀进程、注销、安装、卸载等操作仅在用户同意的隔离环境执行。先保存工作。不可按映像名批量结束进程。

## 2. A 组安装版

[下载原始 RC4 ZIP](https://github.com/doubyoungle/claude-code-web/actions/runs/52560763658/artifacts/18161862043) 需要登录 GitHub。2026-12-30 核对产物仍有效，预计 2027-01-28 16:15 UTC 到期。失效时可用已保存且 EXE 哈希匹配的原文件。无原文件时记录 A 组环境阻断，继续 B 组。不要用重新构建的 EXE 冒充原件。

- ZIP SHA-256 为 `1fa483d577b2559b27130ac9a5e8c4a44932fadb7c5d8bbc16d56d9cb5fd77bf`。
- `Claude-Code-Web-Setup-0.1.5-RC4-x64.exe` SHA-256 为 `a18b30124e6dba56153ecead7f39c85a438245f651160a3581bbb85d396ebe7f`。

先执行[RC4 清单](0.1.5-rc4-windows-handoff.agent.md)的 W01、W02 和适用的安装步骤。下表是本轮记录索引，每个编号、系统和 Shell 分开填写。原清单包含具体操作、临时项目和验收命令。

| 编号 | 检查和通过标准 |
|---|---|
| W01、W02 | 来源及文件哈希匹配。记录系统、架构、CLI、原安装和配置基线 |
| W03、W04 | 覆盖升级保留数据，全新安装路径、快捷方式正确。没有旧版则 W03 待验 |
| W05、W06、W07 | 单实例、托盘、根路径和 /claude、停止与重启、登录启动及开关恢复 |
| W08、W09、W10 | 中文空格路径、文件编辑与 Git Diff、@ 引用、多标签、150 秒前台任务及 Ctrl+C |
| W11、W12、W13、W14 | 原偏好、工具与审批、双向续聊、同会话互斥及草稿恢复 |
| W15、W16 | 可用时测试 UNC 与 CLI 包装器。核对原配置未变化 |
| W17、W18 | 端口占用时拒绝接管。分别记录带测试任务时 A 停止服务、B 退出、C 托盘异常、D 内置服务异常，核对 PID、创建时间、子树清理和恢复 |
| W19、W20 | 在可丢弃账户分别验证静默安装和卸载。保留用户 CLI、凭据与会话 |
| D01、D02 | 安装版真实断开 4 条 SSE 并保持 1 条对照。115 秒均在，约 130 秒只收空闲项，约 155 秒任务完成、循环 30/30、原 Shell 重连回放续输和清理均正常 |
| D03 | 原构建点的暂存运行时另测 9 组。与 B06 的最新代码分开记录，包含临界输入、重连、二次回收。记录无法精确重叠探针的情况 |
| D04 | 在原防护下检查 Windows 10 原机 `hramsi.dll` / `AmsiScanBuffer` 两次访问冲突，Windows 11 的两次历史 Defender 告警。按时间及进程核对事件 1000、1116、1117 和保护历史。换机无法排除原机问题 |
| D05 | 在具备权限的环境验证跨项目链接拒绝。权限不足记环境阻断，不临时提权 |

W10 切换面板仍可保持订阅。D01、D02 必须运行原版长测。可以直接从已克隆的历史取出脚本，无需切换本地分支或改动安装目录。在安装版运行、端口归属已确认时执行。

```powershell
$rc4 = 'ca2d6bc3c0ca0f98ca8879697ee454b6f5698ff9'
if ($env:CCW_WINDOWS_LONG_TEST) { throw 'Use a fresh PowerShell session' }
$probe = Join-Path $env:TEMP ('rc4-probe-' + [guid]::NewGuid().ToString('N'))
New-Item -ItemType Directory -Path $probe | Out-Null
git archive --format=zip --output="$probe\probe.zip" $rc4 -- scripts/windows-terminal-detach-check.mjs
if ($LASTEXITCODE) { throw 'Missing RC4 source' }
Expand-Archive -LiteralPath "$probe\probe.zip" -DestinationPath "$probe\src"
node "$probe\src\scripts\windows-terminal-detach-check.mjs"
if ($LASTEXITCODE) { throw 'Preserve the failure evidence' }
```

若复查 D03，先退出安装版，在独立目录检出原构建点，使用该点 [Windows 暂存运行时步骤](https://github.com/doubyoungle/claude-code-web/blob/ca2d6bc3c0ca0f98ca8879697ee454b6f5698ff9/packaging/windows/README.md)。不得在有未提交修改的目录切换版本。未做旧版 D03 时单列待验。

## 3. B 组最新 main

从仓库根目录执行。先退出 A 组安装版、开发服务器和其他占用端口的已确认测试实例。以下流程使用临时资料目录或离线夹具，无需调用付费模型。新终端中不要预设 `CLAUDE_DESKTOP_BUILD`、`CCW_WINDOWS_LONG_TEST`。使用独立测试目录，`npm ci` 会替换该目录的 node_modules。

```powershell
if ((Get-NetTCPConnection -LocalPort 30142 -State Listen -ErrorAction SilentlyContinue)) { throw 'Port 30142 busy' }
if ($env:CLAUDE_DESKTOP_BUILD -or $env:CCW_WINDOWS_LONG_TEST) { throw 'Use a fresh PowerShell session' }
if ((node --version) -notmatch '^v26\.') { throw 'Use Node 26' }
npm.cmd ci --ignore-scripts
if ($LASTEXITCODE) { throw 'Install failed' }
node scripts/claude-active-check.mjs --bundled
if ($LASTEXITCODE) { throw 'CLI mutual exclusion failed' }
foreach ($step in 'typecheck','lint','test') {
    npm.cmd run $step
    if ($LASTEXITCODE) { throw "Failed $step" }
}
node packaging/windows/verify-source.mjs
if ($LASTEXITCODE) { throw 'Tray fixture failed' }
npm.cmd run build
if ($LASTEXITCODE) { throw 'Production build failed' }
npx.cmd playwright install chromium --only-shell
if ($LASTEXITCODE) { throw 'Chromium install failed' }
npm.cmd run test:browser:ci
if ($LASTEXITCODE) { throw 'Browser regression failed' }
```

按 [Windows 运行时说明](../packaging/windows/README.md)检查两种 PowerShell。每次只测一个版本，遇到不具备的版本记录阻断，继续另一个可用版本。以下命令只构建临时运行时。安装版退出，确保测试期间不会休眠。先核对普通回归结果，再运行长测。

```powershell
$env:CLAUDE_DESKTOP_BUILD = '1'
try {
    npm.cmd run build
    if ($LASTEXITCODE) { throw 'Desktop build failed' }
    foreach ($version in '5.1','7') {
        if ($version -eq '7' -and -not (Get-Command pwsh.exe -CommandType Application -All -ErrorAction SilentlyContinue |
            Where-Object { $_.Source -notmatch '\\WindowsApps\\' })) {
            Write-Warning 'Standalone PowerShell 7 unavailable. Record B06-7 blocked.'
            continue
        }
        $env:CCW_WINDOWS_LONG_TEST = $version
        node packaging/windows/build.mjs --verify-stage
        if ($LASTEXITCODE) { throw "Preserve evidence for PowerShell $version" }
    }
} finally {
    Remove-Item Env:CCW_WINDOWS_LONG_TEST, Env:CLAUDE_DESKTOP_BUILD -ErrorAction SilentlyContinue
}
```

需要手动检查 B02–B05 时，结束暂存验证后用 `npm.cmd run dev` 打开本地工作台，使用 W08 的隔离项目。验收后 Ctrl+C 退出自己的开发服务。B06 必须用真实暂存托盘。工作区有其他服务时不要同时启动。

| 编号 | 操作及判定 |
|---|---|
| B01 | 检查 CLI 同会话互斥、类型、lint、完整单测、托盘源码、生产构建与 14 组浏览器回归。记录具体失败、通过及跳过数，不将跳过当作通过 |
| B02 | 在盘符根、中文空格路径和可用的 UNC 共享上测试。快速选择 B 后改 C、改回 B、按 Esc、重新定位只读会话。不能误切项目。拒绝访问显示 403，文件、Git 和终端均留在正确项目 |
| B03 | 流式追加时用桌面及窄屏导航、拖动、标题、搜索定位、滚轮打断、工具展开和审批。再次回到底部应恢复跟随。分别记录动画开启与系统默认即时跳转 |
| B04 | 检查 `~/`、`~\`、跨盘、空格、中文、百分号、行号和 PDF 页码。未授权目录重试仍为 403。明确手动授权后，先到或迟到的旧拒绝均只重试一次，正常图片不重载。详见 `scripts/claude-home-links-check.mjs` |
| B05 | 运行 `app/api/claude/turn-end.test.mjs`、`app/api/claude/search-recovery.test.mjs` 和回复浏览器脚本。确认撤回的文字及工具结果消失，保留同轮其他内容，迟到警告和完成状态可见。临时核验失败不得污染磁盘搜索，截断标志在冷读后保留。用离线夹具验证限额，不主动耗尽额度 |
| B06 | 分别记 5.1、7 的 9 组长测，核实真实 SSE、空闲回收、原 PID 和创建时间、前台保护、117 秒附近输入与重连、二次回收、回放续输、Ctrl+C、进程残留及 W06/W18。另记录中文、𠮷、🚀 的回放与续传边界，区分固定 UTF-16 夹具和实测 |
| B07 | 核对 D04、D05、配置摘要和日志脱敏。检查切项目和重新打开 CLI 后的权限模式、供应商及审批。只在用户已允许付费和创建测试会话时复测 W12–W14 |

## 4. 交接与报告

给 Windows 端 ChatGPT Desktop 的首条指令可直接复制以下一段。

> 请先读 AGENTS.md、docs/windows-acceptance.md、docs/0.1.6-windows-delta.md 和 docs/0.1.5-rc4-windows-handoff.agent.md。检查 Git 状态、分支、工作树和 origin，保留本地成果，用最新 origin/main 创建独立 validation/windows-日期时间 分支，若已有本次分支则沿用并记录受测 SHA。先检查主机、30142 和配置基线，再分开执行 A 组 RC4 安装版及 B 组最新源码的适用验收。缺失条件标阻断并继续独立检查。保留防护和现有认证计费，安装、卸载、注销、中断任务及真实付费调用先确认授权。发现问题先保留脱敏证据。在 docs 下按计划新建独立实机报告，不改产品，不覆盖旧报告，不合并、不推送、不发布。

每台主机新建 `docs/windows-acceptance-YYYYMMDD-win11-x64.agent.md` 或对应系统名称的独立报告。同日多轮追加轮次或另取文件名，保留第一次失败证据。每项状态限定为 **通过、失败、环境阻断、待验**。不适用项目列为待验并注明原因。

```text
测试日期、系统版本及架构、Shell 版本、浏览器、Node/npm、CLI 版本和入口
仓库分支、受测完整 SHA、旧安装包 EXE 文件名与 SHA-256、安装方式
对象 | 编号 | 环境 | 操作 | 预期 | 实际 | 状态 | 脱敏证据
A | W01 至 W20 逐项，W18.A/B/C/D 分列
A | D01 至 D05 逐项，D03 明确标注原版暂存
B | B01 至 B07 逐项，B06 单列 5.1 和 7
异常时间、PID 与创建时间、是否复现、退出与清理、配置是否一致
失败和待验项、建议优先级、能否进入下一版 Windows 候选
```

遇到跨项目读取、配置变化、意外计费、会话并发写入、进程误杀或防护告警，立即停止相关实验，保留脱敏时间线。不要附带原始会话、凭据、设置、用户目录或整份事件日志。报告经用户确认再推送至验证分支。

后续更新本页时，追加报告相对链接、对象、SHA 或包哈希、主机、结果和剩余项。新共享提交改变验收范围时同步更新[增量清单](0.1.6-windows-delta.md)。安装器换版时新建对应的安装版清单，保留 RC4 历史证据。
