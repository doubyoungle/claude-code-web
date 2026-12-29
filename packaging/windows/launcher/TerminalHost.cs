// ConPTY starts this console process instead of an unguarded shell.
// Its job handle is private and non-inheritable, even when the server is
// outside the tray job (for example during an isolated runtime smoke test).
using System;
using System.Diagnostics;
using System.IO;
using System.Runtime.InteropServices;

namespace ClaudeCodeWeb
{
    static class TerminalHost
    {
        delegate bool ConsoleHandler(uint signal);
        static readonly ConsoleHandler HandleControl = delegate(uint signal)
        {
            // Only the guard ignores Ctrl+C and Ctrl+Break. The shell and
            // foreground program receive their own console events.
            return signal == 0 || signal == 1;
        };

        [DllImport("kernel32.dll", SetLastError = true)]
        static extern bool SetConsoleCtrlHandler(ConsoleHandler handler, bool add);

        [DllImport("kernel32.dll", SetLastError = true)]
        static extern uint WaitForMultipleObjects(uint count, IntPtr[] handles, bool all, uint timeout);

        static int Main(string[] args)
        {
            try
            {
                int pid;
                if ((args.Length != 2 && args.Length != 3) || !int.TryParse(args[0], out pid) || pid <= 0 ||
                    !Path.IsPathRooted(args[1])) return 1;

                // The optional PowerShell read-line hook is one literal argument.
                // Keep the normal profile and interactive host inside the same job.
                string arguments = "";
                if (args.Length == 3)
                {
                    string name = Path.GetFileName(args[1]);
                    if ((!name.Equals("powershell.exe", StringComparison.OrdinalIgnoreCase) &&
                         !name.Equals("pwsh.exe", StringComparison.OrdinalIgnoreCase)) ||
                        args[2].Contains("\"") || args[2].EndsWith("\\")) return 1;
                    arguments = "-NoExit -Command \"" + args[2] + "\"";
                }

                using (Process host = Process.GetCurrentProcess())
                using (Process server = Process.GetProcessById(pid))
                {
                    // Pin the original process before launching anything.
                    IntPtr owner = server.Handle;
                    if (server.HasExited || server.StartTime > host.StartTime) return 1;
                    if (!SetConsoleCtrlHandler(HandleControl, true))
                        throw new System.ComponentModel.Win32Exception(Marshal.GetLastWin32Error());

                    // Join before spawning the shell. No interval in which a
                    // shell can run outside the guard's job during shutdown.
                    // The OS closes the sole handle on every exit, even a kill.
                    IntPtr job = ProcessJob.Attach(host);
                    using (Process shell = Process.Start(new ProcessStartInfo(args[1]) {
                        Arguments = arguments,
                        UseShellExecute = false,
                        WorkingDirectory = Environment.CurrentDirectory
                    }))
                    {
                        bool member;
                        bool queried = Native.IsProcessInJob(shell.Handle, job, out member);
                        int error = queried ? 0 : Marshal.GetLastWin32Error();
                        if (!queried || !member)
                        {
                            bool exited = shell.HasExited;
                            string state = exited ? "exited=" + shell.ExitCode : "running";
                            if (!exited) shell.Kill();
                            throw new InvalidOperationException((queried
                                ? "Shell did not join the terminal job (member=false"
                                : "IsProcessInJob failed (Win32=" + error)
                                + ", " + Path.GetFileName(args[1]) + ", " + state + ").");
                        }
                        uint result = WaitForMultipleObjects(2, new IntPtr[] { owner, shell.Handle }, false, uint.MaxValue);
                        if (result == 1) return shell.ExitCode;
                        if (result == 0) return 0;
                        throw new System.ComponentModel.Win32Exception(Marshal.GetLastWin32Error());
                    }
                }
            }
            catch (Exception error)
            {
                Console.Error.WriteLine("TerminalHost: " + error.Message);
                return 1;
            }
        }
    }
}
