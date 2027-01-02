import { execFileSync } from "node:child_process";
import { join } from "node:path";

// Observe only the test Node process's pseudoconsoles. Its own regular
// console and console hosts belonging to other applications don't count.
export function terminalHosts(owner) {
  if (!Number.isSafeInteger(owner) || owner <= 0) throw new Error("Invalid PTY owner");
  const powershell = join(process.env.SystemRoot, "System32", "WindowsPowerShell", "v1.0", "powershell.exe");
  const query = `Get-CimInstance Win32_Process -ErrorAction Stop -Filter "ParentProcessId=${owner} AND (Name='conhost.exe' OR Name='OpenConsole.exe')" | ` +
    "Where-Object { $_.CommandLine -match '--headless' } | ForEach-Object { $_.ProcessId }";
  const ids = execFileSync(powershell, ["-NoProfile", "-NonInteractive", "-Command", query], {
    timeout: 15000, windowsHide: true, encoding: "utf8",
  }).trim();
  return ids ? ids.split(/\s+/).map(Number) : [];
}
