// Compiled only into test launchers and the dedicated login checks.
// Even a temporary USERPROFILE would otherwise share the user's Run key.
#if !LOGIN_ITEM_TEST
#error Requires the in-memory login registry
#endif
using System;
using System.IO;
using System.Windows.Forms;
using Microsoft.Win32;

namespace ClaudeCodeWeb
{
    sealed class LoginRegistryStub : IDisposable
    {
        public static readonly LoginRegistryStub CurrentUser = new LoginRegistryStub();
        static object value = "\"C:\\Other Install\\Claude Code Web.exe\" --login";
        static bool manual;

        static void RequireClick()
        {
            if (manual) return;
            // Startup can swallow registry errors. Keep evidence across processes.
            File.WriteAllText(Path.Combine(AppDomain.CurrentDomain.BaseDirectory, "login-write"), "unexpected");
            throw new InvalidOperationException("Unexpected login item write");
        }

        public LoginRegistryStub OpenSubKey(string path)
        {
            if (path != @"Software\Microsoft\Windows\CurrentVersion\Run") throw new ArgumentException("path");
            return this;
        }

        public LoginRegistryStub CreateSubKey(string path)
        {
            RequireClick();
            return OpenSubKey(path);
        }

        public object GetValue(string name, object fallback, RegistryValueOptions options)
        {
            if (name != "Claude Code Web" || options != RegistryValueOptions.DoNotExpandEnvironmentNames)
                throw new ArgumentException("Unexpected Run query");
            return value ?? fallback;
        }

        public void SetValue(string name, object command)
        {
            RequireClick();
            if (name != "Claude Code Web") throw new ArgumentException("name");
            value = command;
        }

        public void DeleteValue(string name, bool throwOnMissing)
        {
            SetValue(name, null);
        }

        public void Dispose() { }

        static void Click()
        {
            manual = true;
            try { LoginItem.Toggle(); }
            finally { manual = false; }
        }

        static int Main()
        {
            string command = "\"" + Application.ExecutablePath + "\" --login";
            foreach (object other in new object[] { value, command + " --other", 1 })
            {
                value = other;
                if (LoginItem.Enabled) return 1;
                try { Click(); return 2; }
                catch (InvalidOperationException) { }
                if (!Equals(value, other)) return 3;
            }
            value = null;
            if (LoginItem.Enabled) return 4;
            Click();
            if (!LoginItem.Enabled || !Equals(value, command)) return 5;
            value = command.ToUpperInvariant();
            if (!LoginItem.Enabled) return 6;
            Click();
            return value == null && !LoginItem.Enabled ? 0 : 7;
        }
    }
}
