import { test } from "node:test";
import assert from "node:assert/strict";
import { mkdtemp, writeFile, mkdir, readFile, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { createJiti } from "jiti";
import { randomUUID } from "node:crypto";

const jiti = createJiti(import.meta.url, { alias: { "@": process.cwd() } });
async function fixture(t) {
  const dir = await mkdtemp(join(tmpdir(), "cli-status-"));
  const env = { CLAUDE_CONFIG_DIR: dir, CLAUDE_WEB_CLI: join(dir, "cli"), CLAUDE_WEB_AUTH: "native" };
  const old = { ...process.env };
  Object.assign(process.env, env);
  t.after(async () => {
    for (const key of Object.keys(env)) {
      if (old[key] === undefined) delete process.env[key];
      else process.env[key] = old[key];
    }
    await rm(dir, { recursive: true, force: true });
  });
  return dir;
}

test("busy marker ignores unrelated, idle, malformed and stale processes", async (t) => {
  const dir = join(await fixture(t), "sessions");
  await mkdir(dir);
  const { cliBusy } = await jiti.import("./cli-busy.ts");
  const sessionId = randomUUID();
  const path = join(dir, process.pid + ".json");
  const entry = { sessionId, pid: process.pid, status: "busy" };
  await writeFile(path, JSON.stringify(entry));
  assert.equal(await cliBusy(sessionId), true);
  assert.equal(await cliBusy(randomUUID()), false);
  await writeFile(path, JSON.stringify({ ...entry, status: "idle" }));
  assert.equal(await cliBusy(sessionId), false);
  await writeFile(path, "{");
  await writeFile(join(dir, "2147483647.json"), JSON.stringify({ ...entry, pid: 2147483647 }));
  assert.equal(await cliBusy(sessionId), false);
  if (process.platform === "darwin") {
    await writeFile(path, JSON.stringify({ ...entry, procStart: "Mon Jan 1 00:00:00 2001" }));
    assert.equal(await cliBusy(sessionId), false);
  }
});

test("catalog shares concurrent version probes and does not cache a failed version", {
  skip: process.platform === "win32",
}, async (t) => {
  const dir = await fixture(t);
  const { GET } = await jiti.import("./route.ts");
  const get = () => GET(new Request("http://127.0.0.1:30142/api/claude", {
    headers: { host: "127.0.0.1:30142", "x-claude-web": "1" },
  }));
  const binary = process.env.CLAUDE_WEB_CLI;
  await writeFile(binary, "#!/bin/sh\necho fixture-secret >&2\nexit 21\n", { mode: 0o700 });
  const failed = await get();
  assert.equal(failed.status, 503);
  assert.doesNotMatch(await failed.text(), /fixture-secret/);
  await writeFile(binary, '#!/bin/sh\necho hit >> "$CLAUDE_CONFIG_DIR/calls"\nsleep 0.15\necho "2.1.358 fixture-secret"\n');
  const results = await Promise.all(Array.from({ length: 4 }, () => get()));
  for (const response of results) {
    assert.equal(response.status, 200);
    assert.equal((await response.json()).version, "2.1.358");
  }
  assert.equal(await readFile(join(dir, "calls"), "utf8"), "hit\n");
});
