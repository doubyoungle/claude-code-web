# Windows 托盘应用与安装包

支持 Windows 10/11 x64（x64 与 arm64 的 Node 运行时都已固定；默认按当前 Node 架构构建）。安装包包含 Node.js（固定 24.24.0，校验 SHA-256）、生产版 Next.js standalone、Claude Agent SDK、`node-pty` Windows 原生模块和一个托盘启动器（`Claude Code Web.exe`，.NET Framework 4.8，系统自带）。使用者仍需自行安装 Claude Code CLI（`claude` 需在 PATH、npm 全局目录或 scoop shims 中），并配置本机 `~/.claude/settings.json`。应用会把内置 Node 目录、`%USERPROFILE%\.local\bin`、`%USERPROFILE%\scoop\shims`、`%APPDATA%\npm` 加入子进程 PATH。

## 本机构建（Windows）

1. 停止开发服务（`npm run dev` 会占用 `.next`；打包前不要有 dev server）。
2. 准备 Node.js/npm，并安装 Inno Setup：`scoop-install inno-setup`（构建需要 `ISCC.exe`；托盘启动器使用 Windows 自带的 `.NET Framework 4.8 csc.exe`，无需额外 SDK）。
3. 在仓库根目录运行：

   ```powershell
   npm run package:win
   ```

   脚本会先执行 `CLAUDE_DESKTOP_BUILD=1` 的 `next build --webpack`，下载并校验 Node 24.24.0 Windows 压缩包（缓存在 `build/windows/cache/`），复制运行时、编译托盘启动器、自动跑打包 smoke 测试，再用 Inno Setup 生成安装包。可用 `ARCH=arm64` 指定架构（需在支持的环境中构建）。

4. 输出：
   - 安装包：`build/windows/Claude-Code-Web-Setup-<version>-<arch>.exe`
   - 便携压缩包：`build/windows/Claude-Code-Web-<version>-<arch>-portable.zip`
   - 未压缩临时目录（可直接运行）：`build/windows/work-<arch>/stage/Claude Code Web/`

## 安装与本机测试

- 双击安装包按向导安装，默认安装到 `%LOCALAPPDATA%\Programs\Claude Code Web`，无需管理员权限；可勾选创建桌面快捷方式。
- 安装完成后启动 `Claude Code Web`：托盘出现图标，自动启动内置服务并打开 `http://127.0.0.1:30142/`。默认访问 `http://127.0.0.1:30142/`；端口 30142 被占用时会拒绝启动并提示先关闭占用进程。
- 托盘菜单：打开工作台、复制地址、查看日志（`%LOCALAPPDATA%\Claude Code Web\Logs\server.log`）、停止/启动服务、登录时启动、退出。
- 退出或强制结束托盘进程时，作业对象会一并结束内置 Node 服务及其子进程；退出前请结束正在运行的 Claude 任务和终端进程。
- 桌面内置终端优先使用 PATH 中独立安装的 PowerShell 7。Windows 10 上商店版 PowerShell 可能脱离终端作业对象，因此选择 Shell 时跳过 WindowsApps 目录，仅有商店版时使用 Windows PowerShell。终端内命令和 Claude CLI 的 PATH 不变。
- 安装包未做代码签名与公证，仅适合本机测试；不会把用户的 Claude 配置、认证信息或会话打入安装包。

## 打包额外检查（可选）

```powershell
node packaging/windows/smoke.mjs "build/windows/work-x64/stage/Claude Code Web"
node packaging/windows/lifecycle.mjs "build/windows/work-x64/stage/Claude Code Web"
```

`lifecycle.mjs` 使用固定端口 30142，验证托盘启动器能启动服务，并验证强制结束启动器时内置 Node 服务随之退出；运行前需停止 dev server。

### CI 暂存验证

```powershell
$env:CLAUDE_DESKTOP_BUILD = "1"
npm run build
Remove-Item Env:CLAUDE_DESKTOP_BUILD
node packaging/windows/build.mjs --verify-stage
```

该模式使用原生架构，在临时目录执行随附 Node.js 校验、运行时装配、托盘编译和真实本机终端检查。网页在随机回环端口启动，使用隔离资料目录。成功或失败均清理暂存目录。另可运行 `node packaging/windows/verify-source.mjs` 体验托盘源码夹具的端口竞争、单实例和进程回收检查。
