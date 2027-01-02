import { cpSync, existsSync, mkdirSync, rmSync } from "node:fs";
import { join } from "node:path";

// Next tracing can retain package.json but omit the dynamically loaded
// ConPTY output worker and the separate console-list helper.
export function stageWindowsPty(source, target, arch) {
  const native = "prebuilds/win32-" + arch;
  rmSync(target, { recursive: true, force: true });
  mkdirSync(target, { recursive: true });
  for (const path of ["package.json", "lib", native, "LICENSE"]) {
    cpSync(join(source, path), join(target, path), { recursive: true });
  }
  for (const path of [
    "lib/worker/conoutSocketWorker.js",
    "lib/shared/conout.js",
    "lib/conpty_console_list_agent.js",
    native + "/conpty.node",
    native + "/conpty/conpty.dll",
    native + "/conpty/OpenConsole.exe",
  ]) {
    if (!existsSync(join(target, path))) throw new Error("Missing Windows node-pty runtime file " + path);
  }
}
