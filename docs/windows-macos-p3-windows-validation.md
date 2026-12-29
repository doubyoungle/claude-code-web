# P3 Windows 实机验收记录

当前可用主机为 macOS arm64。UTM 当前没有已注册虚拟机，本轮没有可操作的交互式 Windows 环境。Windows 的自动化结果使用 GitHub Actions 原生 Windows runner。P2 对照见 [Windows 验收记录](windows-macos-p2-windows-validation.md) 和 [P2 最终 Windows CI](https://github.com/doubyoungle/claude-code-web/actions/runs/52419093127/job/162150158577)。

| 场景 | P3 自动化验收依据 | Windows 交互式实机 |
| --- | --- | --- |
| 浏览器端会话、附件、命令、搜索和终端交互 | Windows CI Chromium 浏览器回归，使用临时工作区和本地测试进程 | 待验。需确认用户配置、浏览器偏好及真实终端任务。 |
| 托盘生命周期、端口占用和监听实例 | `verify-source.mjs` 编译托盘，验证端口竞争、实例归属、进程回收、强杀和重启 | 待验。需检查通知区域、任务管理器、默认浏览器及登录启动。 |
| 实际 Windows 载荷 | `build.mjs --verify-stage` 下载并校验锁定 Node.js，复制实际 standalone 输出和本机 PTY，编译当前托盘源码，从临时目录运行网页和终端检查 | 待验。需在自己的 Windows 安装环境验证应用启动与文件权限。 |
| Claude CLI 工具、环境和参数 | 跨平台夹具走实际 CLI 启动入口，核对原生参数、诊断及退出行为 | 待验。真实供应商、SMB 共享和用户自定义批处理需用户机器。 |
| x64 与 arm64 | 暂存验证执行 runner 的原生架构，确认随附解释器和终端模块对应 | Windows arm64 实机待验。 |
| 安装器、登录项、升级和卸载 | 暂存测试结束于编译及启动检查 | 待候选安装包，检查首次安装、覆盖、卸载和登录项残留。 |

暂存模式结束后回收载荷和资料目录。Mac 独立运行同类暂存验证，由本机 Swift 工具链编译菜单栏程序，再使用锁定的 Node.js 运行 standalone 服务及原生 PTY。两个平台各自使用对应的载荷布局及本机运行时。
