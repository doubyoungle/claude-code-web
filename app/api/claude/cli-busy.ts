import { execFile } from "node:child_process";
import { readdir, readFile, readlink } from "node:fs/promises";
import { hostname } from "node:os";
import { join } from "node:path";
import { setTimeout as delay } from "node:timers/promises";
import { promisify } from "node:util";
import { claudeDir } from "@/lib/claude-env.mjs";

async function marker(path: string) {
  try {
    return JSON.parse(await readFile(path, "utf8"));
  } catch (error) {
    // The CLI may be rewriting its JSON when the watch or submission arrives.
    if (!(error instanceof SyntaxError)) throw error;
    await delay(15);
    return JSON.parse(await readFile(path, "utf8"));
  }
}

// A shared profile can hold markers from other boots and PID namespaces.
async function localDomain(domain: unknown) {
  if (domain == null || domain === process.platform) return true;
  if (process.platform === "win32") return domain === "win32:" + hostname().toLowerCase();
  if (process.platform === "linux" && typeof domain === "string" && domain.startsWith("linux:")) {
    const [boot, namespace] = await Promise.all([
      readFile("/proc/sys/kernel/random/boot_id", "utf8"),
      readlink("/proc/self/ns/pid"),
    ]);
    const [, token, ...scope] = domain.split(":");
    if (scope.join(":") !== namespace || token.length < 8) return false;
    const bootId = boot.trim();
    return bootId.startsWith(token) || bootId.replaceAll("-", "").startsWith(token);
  }
  return false;
}

// Local Claude Code publishes a per-process marker during a turn. This is
// advisory: older versions may not publish one, and idle sessions stay open.
export async function cliBusy(id: string) {
  const dir = join(claudeDir(), "sessions");
  const files = await readdir(dir, { withFileTypes: true }).catch(() => []);
  for (const file of files) {
    if (!file.isFile() || !/^[1-9]\d{0,9}\.json$/.test(file.name)) continue;
    try {
      const info = await marker(join(dir, file.name));
      if (info.sessionId !== id || info.status !== "busy" || info.pid !== Number(file.name.slice(0, -5)))
        continue;
      if (!(await localDomain(info.pidDomain))) continue;
      process.kill(info.pid, 0);
      // macOS markers include the UTC ps start time. Ignore a recycled PID.
      if (process.platform === "darwin" && info.procStart) {
        const { stdout } = await promisify(execFile)("/bin/ps", ["-p", String(info.pid), "-o", "lstart="], {
          timeout: 1000, env: { NODE_ENV: process.env.NODE_ENV, LC_ALL: "C", TZ: "UTC" },
        });
        if (stdout.trim() !== info.procStart) continue;
      }
      return true;
    } catch {
      // Missing, stale or partially written markers cannot establish ownership.
    }
  }
  return false;
}
