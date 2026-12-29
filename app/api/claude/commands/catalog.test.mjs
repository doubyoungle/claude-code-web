import { test } from "node:test";
import assert from "node:assert/strict";
import { mkdtemp, rm, mkdir, writeFile, access, realpath } from "node:fs/promises";
import { join } from "node:path";
import { tmpdir } from "node:os";
import { commandCatalog } from "./catalog.ts";

test(
  "Claude command discovery finds project skills without running SessionStart",
  async (t) => {
    const bundled = join(
      process.cwd(),
      `node_modules/@anthropic-ai/claude-agent-sdk-${process.platform}-${process.arch}`,
      process.platform === "win32" ? "claude.exe" : "claude",
    );
    const executable = await realpath(bundled);
    const previous = process.env.CLAUDE_WEB_CLI;
    process.env.CLAUDE_WEB_CLI = executable;
    t.after(() => {
      if (previous === undefined) delete process.env.CLAUDE_WEB_CLI;
      else process.env.CLAUDE_WEB_CLI = previous;
    });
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
    const marker = join(project, "hook-fired");
    await writeFile(
      join(project, ".claude", "settings.json"),
      JSON.stringify({
        hooks: { SessionStart: [{ hooks: [{ type: "command", command: "echo ran > hook-fired" }] }] },
      }),
    );
    const system = Object.fromEntries(Object.entries(process.env).filter(([name]) =>
      /^(?:PATH|PATHEXT|SYSTEMROOT|WINDIR|COMSPEC|TEMP|TMP|TMPDIR)$/i.test(name),
    ));
    const result = await commandCatalog(project, {
      ...system,
      HOME: root,
      USERPROFILE: root,
      APPDATA: join(root, "roaming"),
      LOCALAPPDATA: join(root, "local"),
      CLAUDE_CONFIG_DIR: join(root, "config"),
      ANTHROPIC_BASE_URL: "http://127.0.0.1:1",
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
