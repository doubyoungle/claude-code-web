import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { existsSync, mkdirSync, mkdtempSync, readFileSync, readdirSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test from "node:test";

test("macOS notices cover both traced optional modules and bundled browser dependencies", t => {
  const resources = mkdtempSync(join(tmpdir(), "mac notices "));
  t.after(() => rmSync(resources, { recursive: true, force: true }));
  const modules = join(resources, "runtime/node_modules");
  const target = join(resources, "ThirdPartyNotices");
  const read = path => readFileSync(join(target, path), "utf8");
  mkdirSync(join(modules, "detect-libc"), { recursive: true });
  writeFileSync(join(modules, "detect-libc/package.json"), "{}");
  execFileSync(process.execPath, ["packaging/macos/copy-notices.mjs", resources]);

  for (const path of ["detect-libc/LICENSE", "d3/LICENSE", "dompurify/LICENSE-MPL",
    "next/license.md", "node-pty/LICENSE", "@anthropic-ai/claude-agent-sdk/LICENSE.md",
    "@anthropic-ai/claude-agent-sdk/README.md", "tinyexec/dist/LICENSES.txt"]) {
    assert.equal(read(path), readFileSync(join("node_modules", path), "utf8"), path);
  }
  assert.match(read("dompurify/NOTICE.txt"), /Cure53/);
  assert.match(read("pako/NOTICE.txt"), /Jean-loup Gailly/);
  assert.match(read("readable-stream/node_modules/isarray/LICENSE.md"), /Permission is hereby granted/);
  assert.match(read("remark-math/LICENSE.txt"), /Junyoung Choi/);
  assert.match(read("dingbat-to-unicode/LICENSE.txt"), /Michael Williamson/);
  assert.match(read("next/dist/compiled/NOTICE.txt"), /constants-browserify/);
  for (const path of ["@img", "sharp", "playwright", "eslint", "cytoscape/license-update.mjs"]) {
    assert(!existsSync(join(target, path)), path);
  }
  assert.deepEqual(readdirSync(join(target, "@anthropic-ai")).filter(name => name.startsWith("claude-agent-sdk-")), []);
});
