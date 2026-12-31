# Douby Desk · macOS

Douby Desk 在菜单栏启动本机服务，用默认浏览器打开工作台。使用本机独立安装的 Claude Code CLI。当前公开构建适用于 **Apple Silicon，macOS 14 及以上**。无需另装 Node.js。

## 安装 0.1.6

1. 从 [GitHub Release](https://github.com/doubyoungle/claude-code-web/releases/tag/macos-v0.1.6) 下载 [Douby-Desk-macos-arm64.zip](https://github.com/doubyoungle/claude-code-web/releases/download/macos-v0.1.6/Douby-Desk-macos-arm64.zip) 和 [SHA-256 文件](https://github.com/doubyoungle/claude-code-web/releases/download/macos-v0.1.6/Douby-Desk-macos-arm64.zip.sha256)。在下载目录运行下方命令，确认显示 OK。摘要仅用于核对文件，不能证明开发者身份。
2. 结束旧版中的任务、待审批和终端，保存编辑后从菜单栏退出。先备份旧应用。解压 ZIP，把 **Douby Desk.app** 拖到“应用程序”，从那里打开。
3. 使用 [本机工作台](http://127.0.0.1:30142/) 或[兼容地址](http://127.0.0.1:30142/claude)。菜单栏提供打开工作区、复制地址、查看日志、登录时启动、启停和退出。若端口已占用，先核实监听者。不要同时启动旧版、开发服务和新版。

```sh
shasum -a 256 -c Douby-Desk-macos-arm64.zip.sha256
```

### 首次打开

这是通过 GitHub 直接分发的应用，使用本地临时签名，**未使用 Apple Developer ID 签名，未公证**。macOS 可能无法验证开发者。如果遇到提示，请先核对来源和文件摘要。仅在信任该版本时，按 [Apple 的说明](https://support.apple.com/zh-cn/102445) 在“系统设置 → 隐私与安全性”中针对这个应用选择“仍要打开”。不需要关闭系统防护。如果提示恶意软件、文件已损坏、校验失败或组织策略禁止，请停止安装。

### 配置、升级和回退

- 需要自行安装原版 CLI，确保终端中 `claude --version` 正常。应用搜索 ~/.local/bin、/opt/homebrew/bin、/usr/local/bin 和系统 PATH。默认沿用 ~/.claude/settings.json 中的网关配置。请只使用你有权使用的服务和本人凭据，调用可能计费。详见[运行配置](../../README.md#会话与运行配置)。
- 从 Douby Desk 0.1.5 升级时，应用名、标识、服务地址及配置位置保持不变。使用同一个本机地址和浏览器配置文件可以沿用工作台偏好。日志位于 ~/Library/Logs/DoubyDesk/server.log。
- 从更早的 Claude Code Web 候选版迁移时，应用名称和 macOS 标识不同。无需迁移会话和凭证。系统单独管理两款应用的登录项，按需手动设置。
- 升级时先退出，再手动替换应用。回退时退出新版本，打开备份的旧应用。仅替换应用不会回滚项目文件、会话或手动改过的设置。卸载时不要删除 ~/.claude。
- Intel、Windows 与自动更新不在本次 ZIP 的交付范围。

## 构建与验证

停止开发服务。准备 Node.js、npm 和 Xcode Command Line Tools。在仓库根目录执行以下命令，使用独立临时路径，避免 Next.js 在产物内记录个人主目录。构建来自已提交的 HEAD。生产构建包含独立 Node 24.24.0，初次下载会核对固定 SHA-256。

```sh
set -e
work=$(mktemp -d /private/tmp/douby-build.XXXXXXXX)
printf '%s\n' "$work"
git archive HEAD | tar -xf - -C "$work"
cd "$work"
npm ci --ignore-scripts
CLAUDE_DESKTOP_BUILD=1 npm run build
bash packaging/macos/build.sh --verify-stage
bash packaging/macos/build.sh --zip
```

CI 暂存会编译启动器、装配应用并临时签名，解压 ZIP 后检查两个入口、API 边界、图标、图片优化关闭状态和原生终端，结束时清理临时应用。公开 ZIP 不允许带 RC 标记。构建脚本只在解包验证通过后写出 build/macos/ 下的压缩包与同名 .sha256 文件。项目和 Node 的许可位于 Contents/Resources，其他依赖的说明位于 ThirdPartyNotices。

本机可继续使用 `npm run package:mac` 生成未签名的测试 PKG。只对本机可信的源码和产物执行验证器，验证器会运行提取的应用服务。历史 RC5 的安装包和复验脚本见提交 `b811727d`。

### 退出、浏览器和终端断流

macOS 启动入口在本机服务停止时关闭空闲连接和浏览器预连接，等同一连接上的请求全部完成后再释放连接。启动器仍保留 8 秒退出保护。停止服务前请先保存编辑并结束任务及终端。

运行 `node --test scripts/macos-desktop-stop.test.mjs` 验证预连接、长订阅和在途上传。执行桌面暂存时会保留一个未发送请求的预连接。下方浏览器检查在退出时保持同步页面打开。三项桌面检查都会核对服务的退出原因，强制终止视为失败。

在上述目录继续执行。准备好 Playwright Chromium，确保 30142 空闲。两个脚本各自启动独立服务及临时 HOME，按顺序运行。

```sh
zip="$work/build/macos/Douby-Desk-macos-arm64.zip"
node packaging/macos/verify-package.mjs "$zip"
ditto -x -k "$zip" "$work/expanded"
app="$work/expanded/Douby Desk.app"
npm run test:browser:ci -- --app "$app"
caffeinate -i node scripts/macos-terminal-detach-check.mjs --app "$app"
codesign --verify --deep --strict "$app"
```

普通生产构建可省略 `--app`。终端实验建立 11 个真实 zsh 终端，断开其中 10 个 SSE 连接并检查服务端 TCP 表。覆盖自定义提示符、后台辅助进程、150 秒外部任务、同进程等待与循环、长时间运行的 ZLE 快捷键、第 117 秒输入与重连、原 PID 回放与续输、Ctrl+C 及第二轮回收。耗时约四分钟。异常时保留临时目录和 results.log。

macOS zsh 使用临时启动文件恢复原有 ZDOTDIR 并读取用户配置。只有在前台组、提示符状态和顶层读键应答均确认空闲时才回收。插件移除钩子、探测失败或无应答时延后检查，可通过关闭终端主动释放。其他 Shell 不使用该读键机制。

[0.1.6 验收矩阵](../../docs/0.1.6-macos-release-acceptance.md) · [0.1.5 历史验收](../../docs/0.1.5-macos-release-acceptance.md)
