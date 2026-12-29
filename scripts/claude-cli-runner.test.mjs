import { test } from "node:test";
import assert from "node:assert/strict";
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { checkedCli } from "./claude-cli-runner.mjs";
import { writeCliFixture } from "./claude-cli-fixture.mjs";

test("CLI launch, slow version, nonzero exit and turn timeout have safe separate diagnostics", async (t) => {
  const cwd = await mkdtemp(join(tmpdir(), "probe-"));
  const cli = join(cwd, "missing.exe");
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
  const fixture = (version, turn = "process.exitCode = 1") => {
    process.env.CLAUDE_WEB_CLI = writeCliFixture(cwd, `
      console.error("fixture-secret");
      if (process.argv[2] === "--version") { ${version} } else { ${turn} }
    `);
  };
  fixture("setTimeout(() => {}, 5000)");
  await assert.rejects(checkedCli(cwd, { versionTimeout: 100 }), /version timeout/);
  fixture('console.log("fixture-secret")');
  await assert.rejects(checkedCli(cwd), /version invalid/);
  fixture("process.exitCode = 0");
  await assert.rejects(checkedCli(cwd), /version empty/);
  fixture("process.exitCode = 17");
  await assert.rejects(checkedCli(cwd), /version failure/);
  fixture('setTimeout(() => console.log("2.1.358"), 100)', 'console.log("fixture-secret"); process.exitCode = 23');
  const failed = await checkedCli(cwd);
  await assert.rejects(failed.run(["fixture-secret"]), /turn failure/);
  fixture('console.log("2.1.358")', "setTimeout(() => {}, 5000)");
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
