import { test } from "node:test";
import assert from "node:assert/strict";
import { mkdtemp, writeFile, mkdir, readFile, readlink, rm } from "node:fs/promises";
import { hostname, tmpdir } from "node:os";
import { join } from "node:path";
import { createJiti } from "jiti";
import { randomUUID } from "node:crypto";
import { writeCliFixture } from "../../../scripts/claude-cli-fixture.mjs";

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
  await writeFile(path, JSON.stringify({ ...entry, pidDomain: "unknown" }));
  assert.equal(await cliBusy(sessionId), false);
  await writeFile(path, JSON.stringify({ ...entry, pidDomain: process.platform }));
  assert.equal(await cliBusy(sessionId), true);
  if (process.platform === "win32") {
    await writeFile(path, JSON.stringify({ ...entry, pidDomain: "win32:" + hostname().toLowerCase() }));
    assert.equal(await cliBusy(sessionId), true);
    await writeFile(path, JSON.stringify({ ...entry, pidDomain: "win32:other-" + randomUUID() }));
    assert.equal(await cliBusy(sessionId), false);
  }
  if (process.platform === "linux") {
    const machine = (await readFile("/etc/machine-id", "utf8")).trim();
    const ns = await readlink("/proc/self/ns/pid");
    const stat = await readFile("/proc/self/stat", "utf8");
    const ticks = stat.slice(stat.lastIndexOf(")") + 2).split(" ")[19];
    for (const [pidDomain, procStart, expected] of [
      [`linux:${machine}:${ns}`, ticks, true],
      [`linux:${machine}:${ns}`, "0", false],
      [`linux:${randomUUID()}:${ns}`, ticks, false],
      [`linux:${machine}:pid:[0]`, ticks, false],
    ]) {
      await writeFile(path, JSON.stringify({ ...entry, pidDomain, procStart }));
      assert.equal(await cliBusy(sessionId), expected);
    }
  }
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

test("catalog shares concurrent version probes and does not cache a failed version", async (t) => {
  const dir = await fixture(t);
  process.env.CLAUDE_WEB_CLI = writeCliFixture(dir, 'console.error("fixture-secret"); process.exit(21);');
  const { GET } = await jiti.import("./route.ts");
  const get = () => GET(new Request("http://127.0.0.1:30142/api/claude", {
    headers: { host: "127.0.0.1:30142", "x-claude-web": "1" },
  }));
  const failed = await get();
  assert.equal(failed.status, 503);
  assert.doesNotMatch(await failed.text(), /fixture-secret/);
  assert.equal(writeCliFixture(dir, `
    const fs = require("node:fs");
    fs.appendFileSync(${JSON.stringify(join(dir, "calls"))}, "hit\\n");
    setTimeout(() => console.log("2.1.358 fixture-secret"), 150);
  `), process.env.CLAUDE_WEB_CLI);
  const results = await Promise.all(Array.from({ length: 4 }, () => get()));
  for (const response of results) {
    assert.equal(response.status, 200);
    assert.equal((await response.json()).version, "2.1.358");
  }
  assert.equal(await readFile(join(dir, "calls"), "utf8"), "hit\n");
});
