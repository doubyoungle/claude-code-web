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

## P3 原生运行记录

[第二轮 Windows 作业](https://github.com/doubyoungle/claude-code-web/actions/runs/52439650387/job/162219248068) 在 x64 上通过 275 / 283 项、十组 Chromium、托盘源码生命周期和 standalone 构建。8 项平台跳过为 POSIX 继承管道、字面反斜杠管理与上传、Git 尾空格，另有 macOS SDK 别名、卷大小写、Git 大小写改名和文件元数据 4 项。

该轮同时复现同会话发送返回 200 和临时终端等待输出超时。复验须看到同会话 409、其他会话 200、退出后恢复，以及临时目录下实际命令的输出。Windows 进程标记按本机主机名核对，终端检查等待交互提示并响应光标请求。最终状态以[整合分支对应提交的工作流](https://github.com/doubyoungle/claude-code-web/actions/workflows/ci.yml?query=branch%3Aintegration%2Fwindows-macos)为准。

[Windows 复测](https://github.com/doubyoungle/claude-code-web/actions/runs/52441679051/job/162226001513) 已通过真实 CLI、完整 Node 测试、浏览器和托盘源码检查。临时目录内的 Shell 在输出前退出。后续复验保留系统运行库变量，并按托盘启动器顺序将随附 Node 放在原 PATH 之前。用户目录和 Claude 配置仍隔离。

[浏览器复测](https://github.com/doubyoungle/claude-code-web/actions/runs/52443549769/job/162232223780) 通过全部十组场景。临时载荷在首条输出前返回 PTY 退出码 -1。原脚本只检查 package.json，无法识别 Next.js 追踪遗漏的 ConPTY 工作线程。现按 pi-web 保留完整运行代码和目标架构预构建模块，新增 `scripts/windows-stage.test.mjs` 模拟残缺的追踪目录，覆盖 x64 和 arm64 文件清单。原生执行仍以 Windows 作业中的命令输出为准。

## 最终结果

[0e4c9686 Windows x64 作业](https://github.com/doubyoungle/claude-code-web/actions/runs/52444797192/job/162236346743) 通过。284 项中 276 通过、8 项平台专用跳过、0 失败。真实 CLI 占用与恢复、托盘进程树、十组 Chromium、普通与 standalone 构建均通过。补齐工作线程后，临时运行目录内的原生终端成功执行命令，并通过事件流返回预期结果。该轮没有 Windows 交互式实机结果，文首待验项全部保留。
