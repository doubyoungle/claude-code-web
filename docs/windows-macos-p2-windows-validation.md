# Windows 实机验收记录

当前开发主机为 macOS，未发现可用的 Windows 交互式机器或 UTM Windows 虚拟机。原生 Windows GitHub Actions 作为自动化环境。交互式实机状态单独记录。

| 场景 | Windows 自动化覆盖 | 交互式实机 |
| --- | --- | --- |
| CLI 超时、中止、输出超限及子进程回收 | Windows 原生子进程夹具断言 | 待验 |
| CMD 字面参数、文件类型筛选与项目目录 | 原生 argv、中文临时目录、模拟 UNC 入参 | 真实 SMB 共享与用户自定义包装器待验 |
| 空闲和繁忙终端、查询失败和目录别名 | Windows 查询进程与 junction 夹具 | 拖动界面、长驻真实 CLI 和终端任务待验 |
| 旧端口占用、启动竞争、验证监听 PID | 编译托盘源码并启动临时服务器，竞争者返回 HTTP 200 | 托盘消息、默认浏览器与登录启动待验 |
| 强杀托盘、服务器崩溃、子孙退出、重启、单实例 | 启动器和三层 Node 进程的原生运行测试 | 任务管理器、交互式停止和真实 PTY 待验 |
| 安装、静默安装、卸载及登录项清理 | 本轮范围是临时源代码验证 | 候选安装包准备后验收 |

自动化入口为 `node packaging/windows/verify-source.mjs`。该脚本需要 Windows 与 .NET Framework C# 编译器，在端口 30142 可用时运行。临时文件和测试进程由脚本回收。

首次 Windows CI 成功执行了 CLI 子孙进程回收、npm 参数原样传递和本机终端忙碌检测。首轮另外发现两项差异。Windows 的继承管道夹具会立即正常退出，所以只在 POSIX 上断言延迟超时。Windows 终端授权使用与目标相同的原生路径解析来处理已批准目录的短路径。 [首次 Windows CI](https://github.com/doubyoungle/claude-code-web/actions/runs/52418257951/job/162147300180)
