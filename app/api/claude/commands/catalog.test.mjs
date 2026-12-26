import { test } from "node:test";
import assert from "node:assert/strict";
import { mkdtemp, rm, mkdir, writeFile, access } from "node:fs/promises";
import { join } from "node:path";
import { tmpdir } from "node:os";
import { spawnSync } from "node:child_process";
import { commandCatalog } from "./catalog.ts";

test(
  "Claude command discovery finds project skills without running SessionStart",
  {
    skip: spawnSync("which", ["claude"]).status !== 0,
  },
  async (t) => {
    const root = await mkdtemp(join(tmpdir(), "claude-command-catalog-"));
    t.after(() => rm(root, { recursive: true, force: true, maxRetries: 8, retryDelay: 100 }));
    const project = join(root, "project");
    const skill = join(project, ".claude", "skills", "test-command-menu");
    await mkdir(skill, { recursive: true });
    await writeFile(
      join(skill, "SKILL.md"),
      "---\nname: test-command-menu\ndescription: Test discovery\n---\nHello",
    );
    const commands = join(root, "config", "commands");
    await mkdir(commands, { recursive: true });
    await writeFile(join(commands, "user-command.md"), "---\ndescription: User command\n---\nTest");
    const marker = join(root, "hook");
    await writeFile(
      join(project, ".claude", "settings.json"),
      JSON.stringify({
        hooks: { SessionStart: [{ hooks: [{ type: "command", command: 'touch "' + marker + '"' }] }] },
      }),
    );
    const result = await commandCatalog(project, {
      PATH: process.env.PATH,
      HOME: root,
      CLAUDE_CONFIG_DIR: join(root, "config"),
    });
    assert.ok(result.some(({ name, source }) => name === "compact" && source === "prompt"));
    assert.ok(result.some(({ name }) => name === "user-command"));
    assert.ok(
      result.some(
        ({ name, source, description }) =>
          name === "test-command-menu" && source === "skill" && description.includes("Test discovery"),
      ),
    );
    assert.ok(result.every(({ name }) => !name.startsWith("__")));
    await assert.rejects(access(marker), { code: "ENOENT" });
  },
);
