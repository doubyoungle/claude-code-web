// Fixed process tree for terminal-lifecycle.test.mjs. Only the leaf announces
// readiness, after all the parent/child relationships under test exist.
import { spawn } from "node:child_process";
import { fileURLToPath } from "node:url";

const role = process.argv[2];
if (role === "leaf") {
  console.log("ready");
  setTimeout(() => {}, 30_000);
} else if (role === "guard" || role === "shell") {
  const next = role === "guard" ? "shell" : "leaf";
  const child = spawn(process.execPath, [fileURLToPath(import.meta.url), next], {
    stdio: "inherit", windowsHide: true,
  });
  child.once("exit", (code) => { process.exitCode = code ?? 1; });
} else {
  throw new Error("Expected guard, shell or leaf");
}
