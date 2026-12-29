# macOS 本机菜单栏应用

支持 macOS 14 及以上。安装包包含 Node.js、生产版 Next.js、Claude Agent SDK、终端的本机模块。使用者仍需自行安装 Claude Code CLI，并配置本机 `~/.claude/settings.json`。应用会在 ~/.local/bin、/opt/homebrew/bin、/usr/local/bin 以及系统 PATH 中查找 claude。

1. 停止开发服务。准备 Node、npm、Xcode Command Line Tools 并执行 `npm ci --ignore-scripts`。
2. 运行 `npm run package:mac`。首次构建下载与当前 Node 架构相同的官方 Node 24.24.0，核对固定 SHA-256 值。已缓存对应压缩包且依赖齐全时可离线打包。
3. 在 `build/macos/` 找到本机架构的 pkg。也可使用日志里打印的 app 路径，不安装就直接运行。执行 `node packaging/macos/smoke.mjs "/完整路径/Claude Code Web.app"` 可以在临时端口检查捆绑的网页服务。
4. 安装后打开「应用程序」中的 Claude Code Web。菜单栏提供打开工作区、复制地址、查看日志、登录启动、启停和退出。登录启动由 macOS 管理，可能需要在系统设置中批准。
5. 默认访问 http://127.0.0.1:30142/ 。端口占用时会保留已运行的服务。日志位于 `~/Library/Logs/ClaudeCodeWeb/server.log`。退出前请结束正在运行的 Claude 任务和终端进程。

本地构建使用临时签名，pkg 未使用 Developer ID 签名，未做公证。请仅用于本机测试。不会将你的 Claude 配置、认证信息和会话打入安装包。

### CI 暂存验证

```sh
CLAUDE_DESKTOP_BUILD=1 npm run build
bash packaging/macos/build.sh --verify-stage
```

此模式在临时目录编译菜单栏程序并装配实际应用载荷，校验随附 Node.js，在临时回环端口检查网页资源、API 边界和打包后的本机终端，结束后删除临时应用。正式签名与安装包生成在发布流程中执行。

### 终端断流回归

在 macOS 上执行普通生产构建后，确保 30142 空闲，运行下面的实验。脚本创建临时 HOME 和项目，启动生产服务。运行期间请保持机器唤醒。

```sh
npm run build
caffeinate -i node scripts/macos-terminal-detach-check.mjs
```

脚本建立 11 个真实 zsh 终端，断开其中 10 个 SSE 连接并检查服务端 TCP 表。覆盖自定义提示符、后台辅助进程、150 秒外部任务、同进程等待与循环、长时间运行的 ZLE 快捷键、第 117 秒输入与重连、原 PID 回放与续输、Ctrl+C 及第二轮回收。耗时约四分钟。异常时保留临时目录和 results.log。

macOS zsh 使用临时启动文件恢复原有 ZDOTDIR 并读取用户配置。只有在前台组、提示符状态和顶层读键应答均确认空闲时才回收。插件移除钩子、探测失败或无应答时延后检查，可通过关闭终端主动释放。其他 Shell 不使用该读键机制。
