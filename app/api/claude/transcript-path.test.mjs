import assert from "node:assert/strict";
import { mkdir, mkdtemp, realpath, rm, symlink, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { tmpdir } from "node:os";
import { randomUUID } from "node:crypto";
import test from "node:test";
import { createJiti } from "jiti";
import {
  claudeProjectDirName,
  javaStringHash,
} from "../../../lib/claude-transcript.mjs";

const jiti = createJiti(import.meta.url, { alias: { "@": process.cwd() }, interopDefault: true });

async function linkDirectory(target, link) {
  await symlink(target, link, process.platform === "win32" ? "junction" : "dir");
}

function rowsFor(cwd, id) {
  const base = {
    isSidechain: false,
    userType: "external",
    cwd,
    sessionId: id,
    version: "2.1.358",
    timestamp: new Date().toISOString(),
  };
  const command = {
    ...base,
    type: "user",
    parentUuid: null,
    uuid: randomUUID(),
    message: { role: "user", content: "<command-name>/cost</command-name>" },
  };
  const output = {
    ...base,
    type: "system",
    subtype: "local_command",
    parentUuid: command.uuid,
    uuid: randomUUID(),
    content: "<local-command-stdout>COST_OK</local-command-stdout>",
  };
  return { command, output };
}

async function withConfig(t, configDir) {
  const old = process.env.CLAUDE_CONFIG_DIR;
  process.env.CLAUDE_CONFIG_DIR = configDir;
  t.after(() => {
    if (old === undefined) delete process.env.CLAUDE_CONFIG_DIR;
    else process.env.CLAUDE_CONFIG_DIR = old;
  });
}

test("project directory naming follows the CLI long-path truncation and hash", () => {
  assert.equal(javaStringHash("hello"), 99162322);
  const base = join(tmpdir(), "claude-long-project-" + "a".repeat(180));
  const name = claudeProjectDirName(base);
  assert.equal(name.length, 207);
  assert.match(name, /^[a-zA-Z0-9-]{200}-[a-z0-9]+$/);
  const override = claudeProjectDirName(base, { CLAUDE_CONFIG_DIR: "/tmp/c", CLAUDE_CODE_PROJECT_DIR_NAME: "custom_name" }, "win32");
  assert.equal(override, "custom_name");
  assert.notEqual(
    claudeProjectDirName(base, { CLAUDE_CONFIG_DIR: "/tmp/c", CLAUDE_CODE_PROJECT_DIR_NAME: "con" }, "win32"),
    "con",
  );
});

test("native command history resolves long paths, symlinked config dirs and non-canonical drive casing", async (t) => {
  const root = await realpath(await mkdtemp(join(tmpdir(), "claude-transcript-path-")));
  t.after(() => rm(root, { recursive: true, force: true }));
  const config = join(root, "config");
  await mkdir(config);
  const { commandHistory } = await jiti.import("@/lib/claude-history.ts");

  // Long cwd whose sanitized folder name exceeds the CLI's 200-char limit.
  const longCwd = join(root, "a".repeat(70), "b".repeat(70), "c".repeat(70));
  await mkdir(longCwd, { recursive: true });
  assert.ok(claudeProjectDirName(longCwd).length > 200);
  const longId = randomUUID();
  const longDir = join(config, "projects", claudeProjectDirName(longCwd));
  await mkdir(longDir, { recursive: true });
  const longRows = rowsFor(longCwd, longId);
  await writeFile(
    join(longDir, longId + ".jsonl"),
    [longRows.command, longRows.output].map((row) => JSON.stringify(row)).join("\n") + "\n",
  );
  await withConfig(t, config);
  const longHistory = await commandHistory(longId, longCwd);
  assert.ok(
    longHistory.some(
      (row) => row.type === "assistant" && JSON.stringify(row.message).includes("COST_OK"),
    ),
    JSON.stringify(longHistory),
  );

  // Config directory reached through a symlink/junction.
  const link = join(root, "config-link");
  await linkDirectory(config, link);
  const shortCwd = join(root, "project");
  await mkdir(shortCwd);
  const shortId = randomUUID();
  const shortDir = join(config, "projects", claudeProjectDirName(shortCwd));
  await mkdir(shortDir, { recursive: true });
  const shortRows = rowsFor(shortCwd, shortId);
  await writeFile(
    join(shortDir, shortId + ".jsonl"),
    [shortRows.command, shortRows.output].map((row) => JSON.stringify(row)).join("\n") + "\n",
  );
  await withConfig(t, link);
  const linked = await commandHistory(shortId, shortCwd);
  assert.ok(linked.some((row) => row.type === "assistant" && JSON.stringify(row.message).includes("COST_OK")));

  // Windows drive letter casing differs from the spelling used to create the config dir.
  if (process.platform === "win32") {
    const lowerDrive = config.replace(/^[A-Z]:/, (drive) => drive.toLowerCase());
    await withConfig(t, lowerDrive);
    const lower = await commandHistory(shortId, shortCwd);
    assert.ok(lower.some((row) => row.type === "assistant" && JSON.stringify(row.message).includes("COST_OK")));
  }
});

test("checkpoint snapshots and backup previews work through a symlinked config directory", async (t) => {
  const root = await realpath(await mkdtemp(join(tmpdir(), "claude-checkpoint-symlink-")));
  t.after(() => rm(root, { recursive: true, force: true }));
  const config = join(root, "config");
  const cwd = join(root, "project");
  await mkdir(config);
  await mkdir(cwd);
  await writeFile(join(cwd, "demo.txt"), "new");
  const id = randomUUID();
  const messageId = randomUUID();
  const backup = "0123456789abcdef@v1";
  const dir = join(config, "projects", claudeProjectDirName(cwd));
  const backupsDir = join(config, "file-history", id);
  await mkdir(dir, { recursive: true });
  await mkdir(backupsDir, { recursive: true });
  const time = new Date().toISOString();
  const snapshot = {
    type: "file-history-snapshot",
    messageId,
    snapshot: {
      messageId,
      trackedFileBackups: { "demo.txt": { backupFileName: backup, version: 1, backupTime: time } },
      timestamp: time,
    },
    isSnapshotUpdate: false,
  };
  await writeFile(join(dir, id + ".jsonl"), JSON.stringify(snapshot) + "\n");
  await writeFile(join(backupsDir, backup), "old");
  const link = join(root, "config-link");
  await linkDirectory(config, link);
  await withConfig(t, link);
  const { snapshots, previewFiles } = await jiti.import("./checkpoint/history.ts");
  const result = await snapshots(id, cwd, messageId);
  assert.equal(result.points.get(messageId)?.tracked, 1);
  const diffs = await previewFiles(id, cwd, ["demo.txt"], result.backups);
  assert.deepEqual(diffs, [{ path: "demo.txt", oldText: "new", newText: "old", remove: false }]);
});

test("sameCwd treats symlinks, Windows casing and separator variants as the same project", async (t) => {
  const root = await realpath(await mkdtemp(join(tmpdir(), "claude-cwd-match-")));
  t.after(() => rm(root, { recursive: true, force: true }));
  const project = join(root, "Project");
  await mkdir(project);
  const link = join(root, "link");
  await linkDirectory(project, link);
  const { sameCwd } = await jiti.import("@/lib/cwd-match");
  assert.equal(await sameCwd(project, link), true);
  assert.equal(await sameCwd(project, root), false);
  if (process.platform === "win32") {
    assert.equal(await sameCwd(project, project.toLowerCase()), true);
    assert.equal(await sameCwd(project, project.replaceAll("\\", "/")), true);
  }
});

test("SDK cwd aliases preserve command output and checkpoint rows on macOS", { skip: process.platform !== "darwin" }, async (t) => {
  const root = await realpath(await mkdtemp(join(tmpdir(), "claude-case-alias-")));
  t.after(() => rm(root, { recursive: true, force: true }));
  const cwd = join(root, "Project");
  const alias = join(root, "project");
  const config = join(root, "config");
  await mkdir(cwd);
  if (!(await realpath(alias).catch(() => null))) return t.skip("case-sensitive fixture volume");
  await withConfig(t, config);
  const id = randomUUID();
  const { command, output } = rowsFor(cwd, id);
  const snapshot = {
    type: "file-history-snapshot",
    messageId: command.uuid,
    snapshot: { trackedFileBackups: { "demo.txt": { backupFileName: null } } },
  };
  const dir = join(config, "projects", claudeProjectDirName(cwd));
  await mkdir(dir, { recursive: true });
  await writeFile(join(dir, id + ".jsonl"), [command, output, snapshot].map(row => JSON.stringify(row)).join("\n") + "\n");
  const { commandHistory } = await jiti.import("@/lib/claude-history.ts");
  const { snapshots } = await jiti.import("./checkpoint/history.ts");
  assert.ok(JSON.stringify(await commandHistory(id, alias)).includes("COST_OK"));
  assert.equal((await snapshots(id, alias, command.uuid)).points.get(command.uuid)?.tracked, 1);
});

test("duplicate CLI transcript IDs allow only scoped history and refuse all mutations", async (t) => {
  const root = await realpath(await mkdtemp(join(tmpdir(), "claude-duplicate-")));
  t.after(() => rm(root, { recursive: true, force: true }));
  const config = join(root, "config");
  const id = randomUUID();
  let firstUuid;
  for (const name of ["First", "Second"]) {
    const cwd = join(root, name);
    await mkdir(cwd);
    const dir = join(config, "projects", claudeProjectDirName(cwd));
    await mkdir(dir, { recursive: true });
    const { command } = rowsFor(cwd, id);
    command.message.content = name + " project history";
    if (name === "First") firstUuid = command.uuid;
    await writeFile(join(dir, id + ".jsonl"), JSON.stringify(command) + "\n");
  }
  await withConfig(t, config);
  const cwd = join(root, "First");
  const route = await jiti.import("./route.ts");
  const session = await jiti.import("./session/route.ts");
  const checkpoint = await jiti.import("./checkpoint/route.ts");
  const { allowFileRoot } = await jiti.import("@/lib/file-access");
  allowFileRoot(cwd);
  const headers = { host: "localhost:30142", "x-claude-web": "1" };
  const url = "http://localhost:30142/api/claude";
  const response = await route.GET(new Request(url + "?" + new URLSearchParams({ id, cwd }), { headers }));
  assert.equal(response.status, 200);
  const body = await response.json();
  assert.match(body.readOnly, /仅供查看/);
  assert.match(JSON.stringify(body.messages), /First project history/);
  assert.doesNotMatch(JSON.stringify(body.messages), /Second project history/);
  function post(handler, fields) {
    return handler(new Request(url, { method: "POST", headers, body: JSON.stringify({ id, cwd, ...fields }) }));
  }
  assert.equal((await post(route.POST, { prompt: "test", permissionMode: "strict" })).status, 409);
  for (const action of ["rename", "fork", "delete"])
    assert.equal((await post(session.POST, { action, title: "test", confirmId: id })).status, 409);
  assert.equal((await post(checkpoint.POST, { action: "preview", uuid: firstUuid })).status, 409);
  assert.equal((await post(checkpoint.POST, { action: "restore", uuid: firstUuid, confirm: "0".repeat(64) })).status, 409);
});
