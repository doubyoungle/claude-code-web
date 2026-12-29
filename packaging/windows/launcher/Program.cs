// Claude Code Web.exe: a tray shell around the bundled Next.js server for Windows.
//
//   Claude Code Web.exe                    this, the tray icon
//     └─ payload\node\node.exe server.js   the standalone Next.js server
//          └─ shells / terminals            children of node.exe, stopped with this app
//
// .NET Framework 4.8 ships with Windows 10 and 11, so nothing else needs installing.

using System;
using System.Collections.Generic;
using System.Collections.Specialized;
using System.Diagnostics;
using System.Drawing;
using System.Globalization;
using System.IO;
using System.Net;
using System.Net.Sockets;
using System.Runtime.InteropServices;
using System.Text;
using System.Threading;
using System.Windows.Forms;
using Microsoft.Win32;

namespace ClaudeCodeWeb
{
    static class Program
    {
        [STAThread]
        static void Main(string[] args)
        {
            Application.EnableVisualStyles();
            Application.SetCompatibleTextRenderingDefault(false);
            bool atLogin = false;
            foreach (string arg in args)
            {
                if (arg == "--login") atLogin = true;
            }
            TrayApp app = new TrayApp();
            if (app.Start(atLogin)) Application.Run(app);
        }
    }

    sealed class TrayApp : ApplicationContext
    {
        public const string AppName = "Claude Code Web";
        const string Port = "30142";
        const string Url = "http://127.0.0.1:30142/";
        const string MutexName = @"Local\local.claudecodeweb.desktop";
        const string OpenEventName = MutexName + ".open";

        readonly string appDir = Path.GetDirectoryName(Application.ExecutablePath);
        readonly Control ui = new Control();
        readonly object logLock = new object();
        readonly Queue<string> logTail = new Queue<string>();

        Mutex single;
        EventWaitHandle openEvent;
        RegisteredWaitHandle openRequest;
        NotifyIcon tray;
        ContextMenuStrip menu;
        ToolStripMenuItem statusItem;
        ToolStripMenuItem openItem;
        ToolStripMenuItem copyItem;
        ToolStripMenuItem logItem;
        ToolStripMenuItem toggleItem;
        ToolStripMenuItem loginItem;
        Process server;
        IntPtr job = IntPtr.Zero;
        StreamWriter logWriter;
        string logPath;
        System.Windows.Forms.Timer checkTimer;
        DateTime startedAt;
        bool ready;
        bool stopping;
        bool quitting;
        bool openWhenReady;
        bool startupDialogShown;
        bool loginLaunch;
        string detail = "正在启动";

        public bool Start(bool atLogin)
        {
            ui.CreateControl();
            loginLaunch = atLogin;
            bool created;
            single = new Mutex(true, MutexName, out created);
            if (!created)
            {
                if (!atLogin)
                {
                    try
                    {
                        using (EventWaitHandle existing = EventWaitHandle.OpenExisting(OpenEventName))
                            existing.Set();
                    }
                    catch (WaitHandleCannotBeOpenedException) { }
                }
                single.Dispose();
                single = null;
                return false;
            }
            try
            {
                LoginItem.Refresh();
            }
            catch (Exception)
            {
                // A locked-down registry must not stop the app from starting.
            }
            if (!PortAvailable())
            {
                if (!atLogin) MessageBox.Show(
                    "端口 " + Port + " 已被占用。请先关闭占用该端口的程序，再重新启动 Claude Code Web。",
                    AppName,
                    MessageBoxButtons.OK,
                    MessageBoxIcon.Error);
                Cleanup();
                return false;
            }
            BuildTray();
            openEvent = new EventWaitHandle(false, EventResetMode.AutoReset, OpenEventName);
            openRequest = ThreadPool.RegisterWaitForSingleObject(openEvent, delegate
            {
                try
                {
                    ui.BeginInvoke(new Action(delegate
                    {
                        if (quitting) return;
                        if (ready) OpenUrl();
                        else openWhenReady = true;
                    }));
                }
                catch (InvalidOperationException) { }
            }, null, Timeout.Infinite, false);
            openWhenReady = !atLogin;
            try
            {
                StartServer();
            }
            catch (Exception error)
            {
                FailStartup(error.Message, false);
                return false;
            }
            startedAt = DateTime.UtcNow;
            checkTimer = new System.Windows.Forms.Timer();
            checkTimer.Interval = 500;
            checkTimer.Tick += delegate { CheckReady(); };
            checkTimer.Start();
            UpdateMenu();
            return true;
        }

        void BuildTray()
        {
            menu = new ContextMenuStrip();
            statusItem = new ToolStripMenuItem(AppName);
            statusItem.Enabled = false;
            menu.Items.Add(statusItem);
            openItem = new ToolStripMenuItem("打开工作台", null, delegate { OpenUrl(); });
            openItem.Font = new Font(openItem.Font, FontStyle.Bold);
            menu.Items.Add(openItem);
            copyItem = new ToolStripMenuItem("复制地址", null, delegate
            {
                try
                {
                    Clipboard.SetText(Url);
                }
                catch (Exception)
                {
                    // Clipboard can be locked by another process.
                }
            });
            menu.Items.Add(copyItem);
            logItem = new ToolStripMenuItem("查看日志", null, delegate { ShowLog(); });
            menu.Items.Add(logItem);
            menu.Items.Add(new ToolStripSeparator());
            toggleItem = new ToolStripMenuItem("停止服务", null, delegate { ToggleServer(); });
            menu.Items.Add(toggleItem);
            loginItem = new ToolStripMenuItem("登录时启动", null, delegate { ToggleLogin(); });
            menu.Items.Add(loginItem);
            menu.Items.Add(new ToolStripSeparator());
            menu.Items.Add(new ToolStripMenuItem("退出 Claude Code Web", null, delegate { Quit(); }));
            menu.Opening += delegate { UpdateMenu(); };

            tray = new NotifyIcon();
            try
            {
                Icon icon = Icon.ExtractAssociatedIcon(Application.ExecutablePath);
                tray.Icon = icon != null ? icon : SystemIcons.Application;
            }
            catch (Exception)
            {
                tray.Icon = SystemIcons.Application;
            }
            tray.Text = AppName;
            tray.ContextMenuStrip = menu;
            tray.Visible = true;
            tray.MouseClick += delegate(object sender, MouseEventArgs e)
            {
                if (e.Button == MouseButtons.Left && ready) OpenUrl();
            };
        }

        void UpdateMenu()
        {
            if (tray == null) return;
            statusItem.Text = AppName + " — " + detail;
            openItem.Enabled = ready;
            copyItem.Enabled = true;
            logItem.Enabled = logPath != null && File.Exists(logPath);
            bool running = server != null && !HasExited(server);
            toggleItem.Text = running ? "停止服务" : "启动服务";
            toggleItem.Enabled = !stopping;
            try
            {
                loginItem.Checked = LoginItem.Enabled;
            }
            catch (Exception)
            {
                loginItem.Checked = false;
            }
            string tip = AppName + " — " + detail;
            if (tip.Length > 63) tip = tip.Substring(0, 63);
            tray.Text = tip;
        }

        void StartServer()
        {
            string payload = Path.Combine(appDir, "payload");
            string nodeDir = Path.Combine(payload, "node");
            string node = Path.Combine(nodeDir, "node.exe");
            string runtime = Path.Combine(payload, "runtime");
            string script = Path.Combine(runtime, "server.js");
            if (!File.Exists(node) || !File.Exists(script))
                throw new Exception("应用文件不完整，请重新安装 Claude Code Web。");

            string localData = Environment.GetEnvironmentVariable("LOCALAPPDATA");
            if (string.IsNullOrEmpty(localData) || !Path.IsPathRooted(localData))
                localData = Environment.GetFolderPath(Environment.SpecialFolder.LocalApplicationData);
            if (string.IsNullOrEmpty(localData))
                localData = Path.Combine(Environment.GetFolderPath(Environment.SpecialFolder.UserProfile), "AppData", "Local");
            string logs = Path.Combine(localData, AppName, "Logs");
            Directory.CreateDirectory(logs);
            logPath = Path.Combine(logs, "server.log");
            lock (logLock)
            {
                if (logWriter != null)
                {
                    try { logWriter.Dispose(); } catch (Exception) { }
                }
                logWriter = new StreamWriter(
                    new FileStream(logPath, FileMode.Create, FileAccess.Write, FileShare.ReadWrite),
                    new UTF8Encoding(false));
                logWriter.AutoFlush = true;
                logTail.Clear();
            }

            // Wait for the launcher's one-byte release before loading Next.js.
            // EOF also covers the launcher being terminated before job assignment.
            const string startupGate = "const gate=Buffer.alloc(1);if(require('node:fs').readSync(0,gate,0,1,null)!==1||gate[0]!==49)process.exit(1);require('./server.js')";
            ProcessStartInfo info = new ProcessStartInfo(node, "-e \"" + startupGate + "\"");
            info.UseShellExecute = false;
            info.CreateNoWindow = true;
            info.RedirectStandardOutput = true;
            info.RedirectStandardError = true;
            info.RedirectStandardInput = true;
            info.StandardOutputEncoding = Encoding.UTF8;
            info.StandardErrorEncoding = Encoding.UTF8;
            info.WorkingDirectory = runtime;
            StringDictionary env = info.EnvironmentVariables;
            RemoveEnv(env, "NODE_OPTIONS");
            RemoveEnv(env, "NODE_PATH");
            RemoveEnv(env, "NODE_EXTRA_CA_CERTS");
            RemoveEnv(env, "KEEP_ALIVE_TIMEOUT");
            RemoveEnv(env, "__NEXT_PRIVATE_STANDALONE_CONFIG");
            RemoveEnv(env, "NEXT_MANUAL_SIG_HANDLE");
            RemoveEnv(env, "CLAUDE_WEB_HOSTNAME");
            RemoveEnv(env, "CLAUDE_WEB_PASSWORD");
            RemoveEnv(env, "CLAUDE_WEB_ALLOWED_HOSTS");
            env["HOSTNAME"] = "127.0.0.1";
            env["PORT"] = Port;
            env["CLAUDE_WEB_DESKTOP"] = "1";
            env["NEXT_TELEMETRY_DISABLED"] = "1";
            env["PATH"] = BuildPath(nodeDir, env["PATH"]);

            Process process = new Process();
            process.StartInfo = info;
            process.EnableRaisingEvents = true;
            process.OutputDataReceived += delegate(object sender, DataReceivedEventArgs e)
            {
                AppendLog(e.Data);
            };
            process.ErrorDataReceived += delegate(object sender, DataReceivedEventArgs e)
            {
                AppendLog(e.Data);
            };
            process.Exited += delegate
            {
                try
                {
                    ui.BeginInvoke(new Action(delegate { ServerExited(process); }));
                }
                catch (Exception)
                {
                    // The UI is already gone.
                }
            };
            try
            {
                process.Start();
                server = process;
                AttachJob(process);
                process.BeginOutputReadLine();
                process.BeginErrorReadLine();
                process.StandardInput.BaseStream.WriteByte(49);
                process.StandardInput.Close();
            }
            catch
            {
                if (server == process) StopServer();
                else process.Dispose();
                throw;
            }
            stopping = false;
            ready = false;
            detail = "正在启动";
        }

        static string BuildPath(string nodeDir, string current)
        {
            string home = Environment.GetFolderPath(Environment.SpecialFolder.UserProfile);
            string appData = Environment.GetFolderPath(Environment.SpecialFolder.ApplicationData);
            string localAppData = Environment.GetFolderPath(Environment.SpecialFolder.LocalApplicationData);
            List<string> parts = new List<string>();
            AddDir(parts, nodeDir);
            AddDir(parts, Path.Combine(home, ".local", "bin"));
            AddDir(parts, Path.Combine(home, "scoop", "shims"));
            AddDir(parts, Path.Combine(appData, "npm"));
            AddDir(parts, Path.Combine(localAppData, "Programs", "claude"));
            AddDir(parts, Path.Combine(localAppData, "Programs", "claude-code"));
            if (!string.IsNullOrEmpty(current)) parts.Add(current);
            return string.Join(";", parts.ToArray());
        }

        static void AddDir(List<string> parts, string dir)
        {
            if (!string.IsNullOrEmpty(dir) && Directory.Exists(dir)) parts.Add(dir);
        }

        static void RemoveEnv(StringDictionary env, string name)
        {
            List<string> keys = new List<string>();
            foreach (string key in env.Keys)
            {
                if (string.Equals(key, name, StringComparison.OrdinalIgnoreCase)) keys.Add(key);
            }
            foreach (string key in keys) env.Remove(key);
        }

        static bool HasExited(Process process)
        {
            try
            {
                return process.HasExited;
            }
            catch (Exception)
            {
                return true;
            }
        }

        void AttachJob(Process process)
        {
            job = Native.CreateJobObject(IntPtr.Zero, null);
            if (job == IntPtr.Zero)
            {
                throw new System.ComponentModel.Win32Exception(Marshal.GetLastWin32Error(), "无法创建服务进程组。");
            }
            Native.JOBOBJECT_EXTENDED_LIMIT_INFORMATION limits = new Native.JOBOBJECT_EXTENDED_LIMIT_INFORMATION();
            limits.BasicLimitInformation.LimitFlags = Native.JOB_OBJECT_LIMIT_KILL_ON_JOB_CLOSE;
            int size = Marshal.SizeOf(typeof(Native.JOBOBJECT_EXTENDED_LIMIT_INFORMATION));
            IntPtr buffer = Marshal.AllocHGlobal(size);
            int error = 0;
            try
            {
                Marshal.StructureToPtr(limits, buffer, false);
                if (!Native.SetInformationJobObject(job, Native.JobObjectExtendedLimitInformation, buffer, (uint)size)
                    || !Native.AssignProcessToJobObject(job, process.Handle))
                    error = Marshal.GetLastWin32Error();
            }
            finally
            {
                Marshal.FreeHGlobal(buffer);
            }
            if (error != 0)
            {
                CloseJob();
                throw new System.ComponentModel.Win32Exception(error, "无法将服务加入进程组。");
            }
        }

        void CloseJob()
        {
            if (job == IntPtr.Zero) return;
            Native.CloseHandle(job);
            job = IntPtr.Zero;
        }

        void AppendLog(string line)
        {
            if (line == null) return;
            lock (logLock)
            {
                logTail.Enqueue(line);
                while (logTail.Count > 8) logTail.Dequeue();
                if (logWriter != null)
                {
                    try
                    {
                        logWriter.WriteLine(line);
                    }
                    catch (ObjectDisposedException) { }
                    catch (IOException) { }
                }
            }
        }

        string LogTail()
        {
            lock (logLock)
            {
                return string.Join("\n", logTail.ToArray());
            }
        }

        void CheckReady()
        {
            if (quitting) return;
            if (server == null || HasExited(server))
            {
                if (checkTimer != null) checkTimer.Stop();
                if (!ready && !startupDialogShown) FailStartup("服务启动失败，请查看日志。", true);
                return;
            }
            if (PingServer(server))
            {
                if (checkTimer != null) checkTimer.Stop();
                ready = true;
                AppendLog("[Claude Code Web] Verified listener PID " + server.Id.ToString(CultureInfo.InvariantCulture));
                detail = "运行中";
                UpdateMenu();
                if (openWhenReady)
                {
                    openWhenReady = false;
                    OpenUrl();
                }
                return;
            }
            if ((DateTime.UtcNow - startedAt).TotalSeconds > 45)
            {
                if (checkTimer != null) checkTimer.Stop();
                FailStartup("服务启动超时，请查看日志。", true);
            }
        }

        static bool PingServer(Process process)
        {
            try
            {
                if (HasExited(process) || !OwnsListener(process.Id)) return false;
                HttpWebRequest request = (HttpWebRequest)WebRequest.Create(Url);
                request.Method = "HEAD";
                request.Proxy = null;
                request.Timeout = 1000;
                request.ReadWriteTimeout = 1000;
                request.KeepAlive = false;
                request.AllowAutoRedirect = false;
                using (HttpWebResponse response = (HttpWebResponse)request.GetResponse())
                {
                    return response.StatusCode == HttpStatusCode.OK && !HasExited(process) && OwnsListener(process.Id);
                }
            }
            catch (Exception)
            {
                return false;
            }
        }

        // Windows exposes the PID of each IPv4 listener. Our child must own
        // 127.0.0.1:30142 even when another HTTP service answers during startup.
        static bool OwnsListener(int pid)
        {
            const int InsufficientBuffer = 122;
            const int OwnerPidListeners = 3;
            const int RowSize = 24;
            int size = 0;
            int result = Native.GetExtendedTcpTable(IntPtr.Zero, ref size, false, 2, OwnerPidListeners, 0);
            int port = int.Parse(Port, CultureInfo.InvariantCulture);
            for (int attempt = 0; attempt < 2 && result == InsufficientBuffer && size > 4 && size <= 16 * 1024 * 1024; attempt++)
            {
                int capacity = size;
                IntPtr table = Marshal.AllocHGlobal(capacity);
                try
                {
                    result = Native.GetExtendedTcpTable(table, ref size, false, 2, OwnerPidListeners, 0);
                    if (result != 0) continue;
                    int count = Marshal.ReadInt32(table);
                    if (count < 0 || count > (capacity - 4) / RowSize) return false;
                    for (int index = 0; index < count; index++)
                    {
                        int offset = 4 + index * RowSize;
                        int address = Marshal.ReadInt32(table, offset + 4);
                        int wirePort = Marshal.ReadInt32(table, offset + 8) & 0xffff;
                        int localPort = (ushort)IPAddress.NetworkToHostOrder((short)wirePort);
                        int owner = Marshal.ReadInt32(table, offset + 20);
                        if (address == 0x0100007f && localPort == port && owner == pid) return true;
                    }
                }
                finally { Marshal.FreeHGlobal(table); }
            }
            return false;
        }

        void ServerExited(Process process)
        {
            if (process != server) return;
            server = null;
            ready = false;
            if (quitting || stopping) return;
            if (checkTimer != null) checkTimer.Stop();
            int code = 0;
            try { code = process.ExitCode; } catch (Exception) { }
            CloseJob();
            process.Dispose();
            detail = "服务已退出（代码 " + code.ToString(CultureInfo.InvariantCulture) + "）";
            UpdateMenu();
            if (tray != null && !startupDialogShown)
                tray.ShowBalloonTip(5000, AppName, "服务已意外退出，请查看日志。", ToolTipIcon.Error);
        }

        void FailStartup(string message, bool withLog)
        {
            if (startupDialogShown) return;
            startupDialogShown = true;
            if (checkTimer != null) checkTimer.Stop();
            string text = message;
            if (withLog)
            {
                string tail = LogTail();
                if (tail.Length > 0) text += "\n\n" + tail;
            }
            stopping = true;
            StopServer();
            stopping = false;
            if (!loginLaunch) MessageBox.Show(text, AppName, MessageBoxButtons.OK, MessageBoxIcon.Error);
            quitting = true;
            Cleanup();
            ExitThread();
        }

        void StopServer()
        {
            Process current = server;
            server = null;
            ready = false;
            bool contained = job != IntPtr.Zero;
            CloseJob();
            if (current != null && !HasExited(current))
            {
                try
                {
                    if (!contained || !current.WaitForExit(5000))
                    {
                        if (!HasExited(current)) current.Kill();
                        current.WaitForExit(5000);
                    }
                }
                catch (Exception) { }
            }
            if (current != null)
            {
                try { current.Dispose(); } catch (Exception) { }
            }
            lock (logLock)
            {
                if (logWriter != null)
                {
                    try { logWriter.Dispose(); } catch (Exception) { }
                    logWriter = null;
                }
            }
        }

        void ToggleServer()
        {
            if (stopping) return;
            if (server != null && !HasExited(server))
            {
                DialogResult answer = MessageBox.Show(
                    "停止服务？正在进行的对话、任务和终端将中断。",
                    AppName,
                    MessageBoxButtons.YesNo,
                    MessageBoxIcon.Warning,
                    MessageBoxDefaultButton.Button2);
                if (answer != DialogResult.Yes) return;
                stopping = true;
                StopServer();
                stopping = false;
                detail = "已停止";
                UpdateMenu();
                return;
            }
            if (!PortAvailable())
            {
                MessageBox.Show(
                    "端口 " + Port + " 已被占用。请先关闭占用该端口的程序。",
                    AppName,
                    MessageBoxButtons.OK,
                    MessageBoxIcon.Error);
                return;
            }
            try
            {
                StartServer();
                startedAt = DateTime.UtcNow;
                openWhenReady = true;
                UpdateMenu();
                if (checkTimer == null)
                {
                    checkTimer = new System.Windows.Forms.Timer();
                    checkTimer.Interval = 500;
                    checkTimer.Tick += delegate { CheckReady(); };
                }
                checkTimer.Start();
            }
            catch (Exception error)
            {
                FailStartup(error.Message, false);
            }
        }

        void ToggleLogin()
        {
            try
            {
                LoginItem.Enabled = !LoginItem.Enabled;
            }
            catch (Exception error)
            {
                MessageBox.Show("无法修改登录启动项：" + error.Message, AppName, MessageBoxButtons.OK, MessageBoxIcon.Error);
            }
            UpdateMenu();
        }

        void Quit()
        {
            if (quitting) return;
            if (server != null && !HasExited(server))
            {
                DialogResult answer = MessageBox.Show(
                    "停止服务并退出？正在进行的对话、任务和终端将中断。",
                    AppName,
                    MessageBoxButtons.YesNo,
                    MessageBoxIcon.Warning,
                    MessageBoxDefaultButton.Button2);
                if (answer != DialogResult.Yes) return;
            }
            stopping = true;
            quitting = true;
            Cleanup();
            ExitThread();
        }

        void Cleanup()
        {
            quitting = true;
            if (openRequest != null) { openRequest.Unregister(null); openRequest = null; }
            if (openEvent != null) { openEvent.Dispose(); openEvent = null; }
            if (checkTimer != null)
            {
                checkTimer.Stop();
                checkTimer.Dispose();
                checkTimer = null;
            }
            StopServer();
            if (tray != null)
            {
                tray.Visible = false;
                tray.Dispose();
                tray = null;
            }
            if (menu != null)
            {
                menu.Dispose();
                menu = null;
            }
            if (single != null)
            {
                try { single.ReleaseMutex(); } catch (Exception) { }
                single.Dispose();
                single = null;
            }
        }

        protected override void ExitThreadCore()
        {
            Cleanup();
            base.ExitThreadCore();
        }

        void OpenUrl()
        {
            if (!ready || server == null || !PingServer(server)) return;
            try
            {
                Process.Start(new ProcessStartInfo(Url) { UseShellExecute = true });
            }
            catch (Exception)
            {
                // No default browser; the address can still be copied from the tray menu.
            }
        }

        void ShowLog()
        {
            if (logPath == null) return;
            try
            {
                if (File.Exists(logPath))
                    Process.Start("explorer.exe", "/select,\"" + logPath + "\"");
                else
                    Process.Start("explorer.exe", "\"" + Path.GetDirectoryName(logPath) + "\"");
            }
            catch (Exception) { }
        }

        static bool PortAvailable()
        {
            int number = int.Parse(Port, CultureInfo.InvariantCulture);
            TcpClient client = new TcpClient();
            try
            {
                IAsyncResult attempt = client.BeginConnect("127.0.0.1", number, null, null);
                if (attempt.AsyncWaitHandle.WaitOne(300) && client.Connected) return false;
            }
            catch (SocketException) { }
            finally
            {
                try { client.Close(); } catch (Exception) { }
            }
            TcpListener listener = new TcpListener(IPAddress.Loopback, number);
            try
            {
                listener.Start();
                return true;
            }
            catch (SocketException)
            {
                return false;
            }
            finally
            {
                try { listener.Stop(); } catch (Exception) { }
            }
        }
    }

    static class LoginItem
    {
        const string RunKey = @"Software\Microsoft\Windows\CurrentVersion\Run";
        const string ValueName = "Claude Code Web";

        static string Command
        {
            get { return "\"" + Application.ExecutablePath + "\" --login"; }
        }

        public static bool Enabled
        {
            get
            {
                try
                {
                    using (RegistryKey key = Registry.CurrentUser.OpenSubKey(RunKey))
                    {
                        return key != null && key.GetValue(ValueName) != null;
                    }
                }
                catch (Exception)
                {
                    return false;
                }
            }
            set
            {
                using (RegistryKey key = Registry.CurrentUser.CreateSubKey(RunKey))
                {
                    if (value) key.SetValue(ValueName, Command);
                    else key.DeleteValue(ValueName, false);
                }
            }
        }

        public static void Refresh()
        {
            if (!Enabled) return;
            using (RegistryKey key = Registry.CurrentUser.CreateSubKey(RunKey))
            {
                if (!Equals(key.GetValue(ValueName), Command)) key.SetValue(ValueName, Command);
            }
        }
    }

    static class Native
    {
        public const int JobObjectExtendedLimitInformation = 9;
        public const uint JOB_OBJECT_LIMIT_KILL_ON_JOB_CLOSE = 0x2000;

        [StructLayout(LayoutKind.Sequential)]
        public struct JOBOBJECT_BASIC_LIMIT_INFORMATION
        {
            public long PerProcessUserTimeLimit;
            public long PerJobUserTimeLimit;
            public uint LimitFlags;
            public UIntPtr MinimumWorkingSetSize;
            public UIntPtr MaximumWorkingSetSize;
            public uint ActiveProcessLimit;
            public UIntPtr Affinity;
            public uint PriorityClass;
            public uint SchedulingClass;
        }

        [StructLayout(LayoutKind.Sequential)]
        public struct IO_COUNTERS
        {
            public ulong ReadOperationCount;
            public ulong WriteOperationCount;
            public ulong OtherOperationCount;
            public ulong ReadTransferCount;
            public ulong WriteTransferCount;
            public ulong OtherTransferCount;
        }

        [StructLayout(LayoutKind.Sequential)]
        public struct JOBOBJECT_EXTENDED_LIMIT_INFORMATION
        {
            public JOBOBJECT_BASIC_LIMIT_INFORMATION BasicLimitInformation;
            public IO_COUNTERS IoInfo;
            public UIntPtr ProcessMemoryLimit;
            public UIntPtr JobMemoryLimit;
            public UIntPtr PeakProcessMemoryUsed;
            public UIntPtr PeakJobMemoryUsed;
        }

        [DllImport("kernel32.dll", CharSet = CharSet.Unicode, SetLastError = true)]
        public static extern IntPtr CreateJobObject(IntPtr attributes, string name);

        [DllImport("kernel32.dll", SetLastError = true)]
        public static extern bool SetInformationJobObject(IntPtr job, int infoClass, IntPtr info, uint length);

        [DllImport("kernel32.dll", SetLastError = true)]
        public static extern bool AssignProcessToJobObject(IntPtr job, IntPtr process);

        [DllImport("kernel32.dll", SetLastError = true)]
        public static extern bool CloseHandle(IntPtr handle);

        [DllImport("iphlpapi.dll")]
        public static extern int GetExtendedTcpTable(IntPtr table, ref int size, bool order, int family, int tableClass, int reserved);
    }
}
