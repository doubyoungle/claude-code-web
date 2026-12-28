import { test } from "node:test";
import assert from "node:assert/strict";
import { mkdtemp, writeFile, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { checkedCli } from "./claude-cli-runner.mjs";

test("CLI launch, slow version, nonzero exit and turn timeout have safe separate diagnostics", {
  skip: process.platform === "win32",
}, async (t) => {
  const cwd = await mkdtemp(join(tmpdir(), "probe-"));
  const cli = join(cwd, "fixture");
  const before = { ...process.env };
  const env = { CLAUDE_WEB_AUTH: "native", CLAUDE_WEB_CLI: cli, CLAUDE_CONFIG_DIR: cwd };
  Object.assign(process.env, env);
  t.after(async () => {
    for (const key of Object.keys(env)) {
      if (before[key] === undefined) delete process.env[key];
      else process.env[key] = before[key];
    }
    await rm(cwd, { recursive: true, force: true });
  });
  const log = [];
  t.mock.method(console, "log", (line) => log.push(JSON.parse(line)));
  await assert.rejects(checkedCli(cwd), /version launch/);
  const fixture = (version, turn = "exit 1") =>
    writeFile(cli, `#!/bin/sh
echo fixture-secret >&2
if [ "$1" = "--version" ]; then ${version}; else ${turn}; fi
`, { mode: 0o700 });
  await fixture("exec sleep 5");
  await assert.rejects(checkedCli(cwd, { versionTimeout: 100 }), /version timeout/);
  await fixture("echo fixture-secret");
  await assert.rejects(checkedCli(cwd), /version invalid/);
  await fixture("exit 0");
  await assert.rejects(checkedCli(cwd), /version empty/);
  await fixture("exit 17");
  await assert.rejects(checkedCli(cwd), /version failure/);
  await fixture("sleep 0.1; echo 2.1.358", "echo fixture-secret; exit 23");
  const failed = await checkedCli(cwd);
  await assert.rejects(failed.run(["fixture-secret"]), /turn failure/);
  await fixture("echo 2.1.358", "exec sleep 5");
  const slow = await checkedCli(cwd, { turnTimeout: 100 });
  await assert.rejects(slow.run(["fixture-secret"]), /turn timeout/);
  assert.deepEqual(log.map(({stage,status,exitCode}) => [stage,status,exitCode]), [
    ["version", "launch", null], ["version", "timeout", null], ["version", "invalid", 0],
    ["version", "empty", 0], ["version", "failure", 17], ["version", "ok", 0],
    ["turn", "failure", 23], ["version", "ok", 0], ["turn", "timeout", null],
  ]);
  assert.ok(log[5].elapsedMs >= 90);
  assert.doesNotMatch(JSON.stringify(log), /fixture-secret/);
});
