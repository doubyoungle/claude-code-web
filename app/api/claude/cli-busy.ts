import { execFile } from "node:child_process";
import { readdir, readFile } from "node:fs/promises";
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
      if (info.pidDomain && info.pidDomain !== process.platform) continue;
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
