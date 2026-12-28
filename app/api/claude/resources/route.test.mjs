import { test, after } from "node:test";
import { mkdtemp, writeFile, readFile, mkdir, rm, stat, realpath, symlink } from "node:fs/promises";
import { join } from "node:path";
import { tmpdir } from "node:os";
import assert from "node:assert/strict";
import { createJiti } from "jiti";
const home = await realpath(await mkdtemp(join(tmpdir(), "cc-resource-")));
const old = process.env.HOME;
const oldProfile = process.env.USERPROFILE;
const config = process.env.CLAUDE_CONFIG_DIR;
delete process.env.CLAUDE_CONFIG_DIR;
process.env.HOME = home;
process.env.USERPROFILE = home;
after(async () => {
  if (config) process.env.CLAUDE_CONFIG_DIR = config;
  else delete process.env.CLAUDE_CONFIG_DIR;
  if (old) process.env.HOME = old;
  else delete process.env.HOME;
  if (oldProfile) process.env.USERPROFILE = oldProfile;
  else delete process.env.USERPROFILE;
  await rm(home, { recursive: true, force: true });
});
const jiti = createJiti(import.meta.url, { alias: { "@": process.cwd() } });
const { resource, approvedServers } = await jiti.import("@/lib/claude-resources");
const { getClaudeSettings, saveClaudeSettings } = await jiti.import("@/lib/claude-settings");
const { POST } = await jiti.import("./route.ts");
test("requires local access and rejects unsafe resource keys", async () => {
  assert.equal(
    (await POST(new Request("http://127.0.0.1:30142/api/claude/resources", { method: "POST" }))).status,
    403,
  );
  for (const id of ["../x", "a/b", "constructor", "-option"])
    await assert.rejects(resource({ action: "read", id }));
  await assert.rejects(resource({ action: "install", id: "--help" }));
});
test("CLAUDE.md, skill creation, conflict and archive are scoped to safe files", async () => {
  const memory = await resource({ action: "write", text: "fixtures", revision: "new" });
  assert.deepEqual(await resource({ action: "read" }), memory);
  await assert.rejects(resource({ action: "write", text: "oops", revision: "new" }), { status: 409 });
  const created = await resource({ action: "write", id: "skill", text: "demo", revision: "new" });
  assert.deepEqual(await resource({ action: "skills" }), { skills: ["skill"] });
  await resource({ action: "archive", id: "skill", revision: created.revision });
  assert.deepEqual(await resource({ action: "skills" }), { skills: [] });
  if (process.platform !== "win32") {
    await symlink(home, join(home, ".claude", "skills", "escape"));
    await assert.rejects(resource({ action: "write", id: "escape", text: "bad", revision: "new" }));
  }
});
test("auto backup and revision-checked restore preserve secrets without returning contents", async () => {
  await mkdir(join(home, ".claude"), { recursive: true });
  const file = join(home, ".claude", "settings.json");
  const raw = JSON.stringify({ env: { ANTHROPIC_AUTH_TOKEN: "temporary-secret" }, model: "opus" });
  await writeFile(file, raw);
  const before = await getClaudeSettings();
  const changed = await saveClaudeSettings({ ...before.settings, model: "sonnet" }, before.revision);
  const result = await resource({ action: "backups" });
  assert.equal(result.backups.length, 1);
  assert.doesNotMatch(JSON.stringify(result), /temporary-secret/);
  const id = result.backups[0];
  if (process.platform !== "win32")
    assert.equal((await stat(join(home, ".claude-web", "settings-backups", id))).mode & 0o777, 0o600);
  await assert.rejects(resource({ action: "restore", id, revision: before.revision }), { status: 409 });
  await assert.rejects(resource({ action: "restore", id: "../bad", revision: changed.revision }));
  await resource({ action: "restore", id, revision: changed.revision });
  assert.equal(await readFile(file, "utf8"), raw);
  assert.equal((await resource({ action: "backups" })).backups.length, 2);
});
test("MCP approval is per project, default off, and pinned to exact config", async () => {
  const file = join(home, ".claude.json");
  const srv = { command: "test", env: { TOKEN: "temporary-secret" } };
  await writeFile(file, JSON.stringify({ mcpServers: { docs: srv } }));
  const args = { cwd: home, id: "docs" };
  const view = await resource({ ...args, action: "mcp" });
  assert.doesNotMatch(JSON.stringify(view), /temporary-secret/);
  assert.deepEqual(await approvedServers(home), {});
  const revision = view.servers[0].revision;
  await assert.rejects(resource({ ...args, action: "grant", revision }));
  await resource({ ...args, action: "grant", trusted: true, revision });
  assert.deepEqual(await approvedServers(home), { docs: srv });
  assert.deepEqual(await approvedServers(join(home, ".claude")), {});
  await writeFile(file, JSON.stringify({ mcpServers: { docs: { command: "other" } } }));
  assert.deepEqual(await approvedServers(home), {});
  await assert.rejects(resource({ ...args, action: "grant", trusted: true, revision }), { status: 409 });
});
test("trusted project and local layers preserve opaque keys, isolate skills and reject stale edits", async () => {
  const cwd = join(home, "project");
  const dir = join(cwd, ".claude");
  await mkdir(dir, { recursive: true });
  const file = join(dir, "settings.json");
  const state = {
    env: { TOKEN: "temporary-secret" },
    enabledPlugins: { "demo@fixtures": true },
    permissions: { deny: ["Read(.env)"] },
  };
  await writeFile(file, JSON.stringify(state));
  const args = { cwd, scope: "project", trusted: true };
  await assert.rejects(resource({ ...args, trusted: false, action: "layers" }));
  await assert.rejects(resource({ ...args, trusted: "false", action: "read" }));
  const { layers } = await resource({ ...args, action: "layers" });
  assert.doesNotMatch(JSON.stringify(layers), /temporary-secret/);
  assert.deepEqual(layers.project.settings, { permissions: state.permissions });
  const hooks = { Stop: [{ hooks: [{ type: "command", command: "true" }] }] };
  const write = {
    ...args,
    action: "saveLayer",
    text: JSON.stringify({ hooks, permissions: state.permissions }),
    revision: layers.project.revision,
  };
  await resource(write);
  assert.deepEqual(JSON.parse(await readFile(file, "utf8")), { ...state, hooks });
  await assert.rejects(resource(write), { status: 409 });
  await assert.rejects(resource({ ...write, scope: "local", revision: "new", text: JSON.stringify(state) }));
  await resource({ ...write, scope: "local", revision: "new" });
  assert.deepEqual(JSON.parse(await readFile(join(dir, "settings.local.json"), "utf8")).hooks, hooks);
  for (const [scope, id, file] of [
    ["project", "", "CLAUDE.md"],
    ["local", "", "CLAUDE.local.md"],
    ["project", "demo", ".claude/skills/demo/SKILL.md"],
  ]) {
    await resource({ ...args, scope, id, action: "write", text: "test", revision: "new" });
    assert.equal(await readFile(join(cwd, file), "utf8"), "test");
  }
  assert.deepEqual((await resource({ ...args, action: "skills" })).skills, ["demo"]);
  assert.deepEqual((await resource({ action: "skills" })).skills, []);
});
test("custom directory, project, local and installed plugin MCP require separate grants", async () => {
  const cwd = join(home, "mcp");
  const custom = join(home, "config");
  process.env.CLAUDE_CONFIG_DIR = custom;
  try {
    const plugin = join(custom, "plugins", "demo");
    await mkdir(plugin, { recursive: true });
    await mkdir(join(cwd, ".claude"), { recursive: true });
    await writeFile(
      join(cwd, ".claude", "settings.json"),
      JSON.stringify({ enabledPlugins: { "demo@fixtures": true } }),
    );
    await writeFile(
      join(custom, "plugins", "installed_plugins.json"),
      JSON.stringify({ plugins: { "demo@fixtures": [{ scope: "user", installPath: plugin }] } }),
    );
    await writeFile(
      join(plugin, ".mcp.json"),
      JSON.stringify({ docs: { command: "${CLAUDE_PLUGIN_ROOT}/run" } }),
    );
    await writeFile(
      join(cwd, ".mcp.json"),
      JSON.stringify({ mcpServers: { docs: { command: "project", env: { TOKEN: "temporary-secret" } } } }),
    );
    await writeFile(
      join(custom, ".claude.json"),
      JSON.stringify({ projects: { [cwd]: { mcpServers: { test: { command: "local" } } } } }),
    );
    const args = { cwd, trusted: true };
    const { servers } = await resource({ ...args, action: "mcp" });
    assert.deepEqual(
      servers.map((s) => s.source),
      ["local", "project", "plugin:demo@fixtures"],
    );
    assert.doesNotMatch(JSON.stringify(servers), /temporary-secret/);
    assert.deepEqual(await approvedServers(cwd), {});
    for (const { source, id, revision } of servers)
      await resource({ ...args, source, id, revision, action: "grant" });
    assert.deepEqual(await approvedServers(cwd), {
      test: { command: "local" },
      docs: { command: plugin + "/run" },
    });
    await writeFile(join(plugin, ".mcp.json"), "{}");
    assert.deepEqual(await approvedServers(cwd), { test: { command: "local" } });
  } finally {
    delete process.env.CLAUDE_CONFIG_DIR;
  }
});

test("shared settings parser handles BOM, shape and authentication environment isolation", async (t) => {
  const previous = { ...process.env };
  const dir = join(home, "isolated-env");
  Object.assign(process.env, {
    CLAUDE_WEB_AUTH: "gateway",
    CLAUDE_CONFIG_DIR: dir,
    CLAUDE_CODE_USE_BEDROCK: "1",
    CLAUDE_CODE_USE_VERTEX: "1",
    CLAUDE_CODE_USE_FOUNDRY: "1",
    AWS_BEARER_TOKEN_BEDROCK: "inherited",
    CLAUDE_CODE_OAUTH_TOKEN: "inherited",
    ANTHROPIC_API_KEY: "inherited",
  });
  t.after(() => {
    for (const key of Object.keys(process.env)) if (!(key in previous)) delete process.env[key];
    Object.assign(process.env, previous);
  });
  await mkdir(dir);
  const raw = {
    env: {
      ANTHROPIC_DEFAULT_FABLE_MODEL: "example-model",
      ANTHROPIC_AUTH_TOKEN: "fake",
      ANTHROPIC_BASE_URL: "https://example.invalid",
      ANTHROPIC_MODEL: "opus",
    },
  };
  const file = join(dir, "settings.json");
  await writeFile(file, "\uFEFF" + JSON.stringify(raw));
  const { claudeEnvironment } = await jiti.import("@/lib/claude-env.mjs");
  const { modelSettings } = await jiti.import("./../options.ts");
  assert.equal(modelSettings().defaultModel, "opus");
  assert.equal((await getClaudeSettings()).settings.env.ANTHROPIC_DEFAULT_FABLE_MODEL, "example-model");
  for (const env of [claudeEnvironment(), claudeEnvironment({ requireCredentials: false })]) {
    for (const k of [
      "CLAUDE_CODE_USE_BEDROCK",
      "CLAUDE_CODE_USE_VERTEX",
      "CLAUDE_CODE_USE_FOUNDRY",
      "AWS_BEARER_TOKEN_BEDROCK",
      "CLAUDE_CODE_OAUTH_TOKEN",
      "ANTHROPIC_API_KEY",
    ])
      assert.equal(env[k], undefined);
    assert.equal(env.CLAUDE_CONFIG_DIR, dir);
  }
  process.env.CLAUDE_WEB_AUTH = "native";
  assert.equal(claudeEnvironment().ANTHROPIC_API_KEY, "inherited");
  process.env.CLAUDE_WEB_AUTH = "gateway";
  for (const sample of ["null", "[]", '{"env":null}']) {
    await writeFile(file, sample);
    assert.equal(modelSettings().defaultModel, "");
    assert.throws(() => claudeEnvironment());
  }
});

test("MCP configuration errors are scoped to the damaged source, symlink user settings remain readable", async (t) => {
  const dir = join(home, "sources"),
    cwd = join(home, "trusted-fixture");
  process.env.CLAUDE_CONFIG_DIR = dir;
  t.after(() => {
    delete process.env.CLAUDE_CONFIG_DIR;
  });
  await mkdir(dir);
  await mkdir(join(cwd, ".claude"), { recursive: true });
  await writeFile(join(dir, ".claude.json"), "{broken");
  await writeFile(join(cwd, ".mcp.json"), JSON.stringify({ mcpServers: { demo: { command: "fixture" } } }));
  const args = { trusted: true, cwd };
  const view = await resource({ ...args, action: "mcp" });
  assert.deepEqual(view.issues, [".claude.json"]);
  assert.equal(view.servers[0].id, "demo");
  const file = join(cwd, ".claude", "settings.json");
  await writeFile(file, "[invalid");
  await assert.rejects(resource({ ...args, action: "layers" }), { status: 422 });
  if (process.platform !== "win32") {
    const target = join(home, "safe-user-settings.json");
    await writeFile(target, JSON.stringify({ model: "sonnet" }));
    await symlink(target, join(dir, "settings.json"));
    assert.equal((await resource({ action: "layers" })).layers.user.settings.model, "sonnet");
    await rm(file);
    await symlink(target, file);
    await assert.rejects(resource({ ...args, action: "layers" }));
  }
});

test("plugin mutation and web save share the revision lock", async (t) => {
  const dir = join(home, "plugin-lock");
  process.env.CLAUDE_CONFIG_DIR = dir;
  t.after(() => {
    delete process.env.CLAUDE_CONFIG_DIR;
  });
  await mkdir(dir);
  const file = join(dir, "settings.json");
  await writeFile(file, "{}");
  const { revision } = await getClaudeSettings();
  const { mutateSettingsWithCli } = await jiti.import("@/lib/claude-settings");
  const changed = { enabledPlugins: { "demo@fixtures": true } };
  const mutation = mutateSettingsWithCli(revision, async () => {
    await writeFile(file, JSON.stringify(changed));
    return "";
  });
  const save = saveClaudeSettings({ model: "opus" }, revision);
  await mutation;
  await assert.rejects(save, { status: 409 });
  assert.deepEqual(JSON.parse(await readFile(file, "utf8")), changed);
});

test("CLI mutation exposes a redacted snapshot without blocking reads or bypassing write revisions", async (t) => {
  const dir = join(home, "slow-plugin");
  process.env.CLAUDE_CONFIG_DIR = dir;
  t.after(() => { delete process.env.CLAUDE_CONFIG_DIR; });
  await mkdir(dir);
  const file = join(dir, "settings.json");
  await writeFile(file, JSON.stringify({ model: "sonnet", env: { ANTHROPIC_AUTH_TOKEN: "secret-fixture" } }));
  await writeFile(join(dir, "CLAUDE.md"), "notes");
  const before = await getClaudeSettings();
  const { mutateSettingsWithCli } = await jiti.import("@/lib/claude-settings");
  const started = Promise.withResolvers();
  const release = Promise.withResolvers();
  const mutation = mutateSettingsWithCli(before.revision, async () => {
    await writeFile(file, "{partial");
    started.resolve();
    await release.promise;
    await writeFile(file, JSON.stringify({ model: "opus" }));
    return "";
  });
  // Reads submitted on the same tick as the writer also need a bounded wait.
  const early = getClaudeSettings();
  await started.promise;
  const save = assert.rejects(saveClaudeSettings({ model: "stale" }, before.revision), { status: 409 });
  const reads = Promise.all([early, getClaudeSettings(), resource({ action: "layers" }),
    resource({ action: "backups" }), resource({ action: "skills" }), resource({ action: "read" })]);
  let timer;
  try {
    const [first, view, layers, backups, skills, notes] = await Promise.race([
      reads,
      new Promise((_, reject) => { timer = setTimeout(() => reject(Error("reads blocked by plugin")), 1000); }),
    ]);
    assert.deepEqual(first, { ...before, pluginBusy: true });
    assert.deepEqual(first, view);
    assert.equal(layers.pluginBusy, true);
    assert.deepEqual(layers.layers.user.settings, { model: "sonnet" });
    assert.doesNotMatch(JSON.stringify([view, layers]), /secret-fixture/);
    assert.ok(backups.backups.length > 0);
    assert.deepEqual(skills.skills, []);
    assert.equal(notes.text, "notes");
    assert.equal(await readFile(file, "utf8"), "{partial");
  } finally {
    clearTimeout(timer);
    release.resolve();
    await Promise.all([mutation, save]);
  }
  const after = await getClaudeSettings();
  assert.equal(after.pluginBusy, undefined);
  assert.equal(after.settings.model, "opus");
  await assert.rejects(mutateSettingsWithCli(after.revision, async () => { throw Error("failed"); }), /failed/);
  assert.deepEqual(await getClaudeSettings(), after);
});

test("user resources work when the configured Claude directory is a symlink or junction", async (t) => {
  const real = join(home, "linked-claude-real");
  const link = join(home, "linked-claude");
  await mkdir(join(real, "skills", "demo"), { recursive: true });
  await writeFile(join(real, "CLAUDE.md"), "linked memory");
  await writeFile(join(real, "skills", "demo", "SKILL.md"), "---\nname: demo\ndescription: demo\n---\n");
  await symlink(real, link, process.platform === "win32" ? "junction" : "dir");
  process.env.CLAUDE_CONFIG_DIR = link;
  t.after(() => {
    delete process.env.CLAUDE_CONFIG_DIR;
  });
  assert.equal((await resource({ action: "read" })).text, "linked memory");
  assert.deepEqual((await resource({ action: "skills" })).skills, ["demo"]);
  const saved = await resource({ action: "write", text: "updated memory", revision: (await resource({ action: "read" })).revision });
  assert.equal(saved.text, "updated memory");
  assert.equal(await readFile(join(real, "CLAUDE.md"), "utf8"), "updated memory");
  if (process.platform !== "win32") {
    const outside = join(home, "outside-dir");
    await mkdir(outside);
    await symlink(outside, join(real, "skills", "escape"));
    await assert.rejects(resource({ action: "write", id: "escape", text: "bad", revision: "new" }));
  }
});

test("user-home MCP and command discovery follow os.homedir when HOME and USERPROFILE disagree", async (t) => {
  const previous = {
    HOME: process.env.HOME,
    USERPROFILE: process.env.USERPROFILE,
    CLAUDE_CONFIG_DIR: process.env.CLAUDE_CONFIG_DIR,
  };
  const wrong = join(home, "wrong-home");
  const mcpFile = join(home, ".claude.json");
  const commandsDir = join(home, ".claude", "commands");
  await mkdir(wrong, { recursive: true });
  await mkdir(commandsDir, { recursive: true });
  await writeFile(join(commandsDir, "home-demo.md"), "# demo");
  await writeFile(mcpFile, JSON.stringify({ mcpServers: { homecheck: { command: "fixture" } } }));
  delete process.env.CLAUDE_CONFIG_DIR;
  if (process.platform === "win32") process.env.HOME = wrong;
  else process.env.USERPROFILE = wrong;
  t.after(async () => {
    for (const [key, value] of Object.entries(previous)) {
      if (value === undefined) delete process.env[key];
      else process.env[key] = value;
    }
    await rm(mcpFile, { force: true });
    await rm(commandsDir, { recursive: true, force: true });
  });
  const { servers } = await resource({ action: "mcp" });
  assert.ok(servers.some((s) => s.source === "user" && s.id === "homecheck"));
  const { menuCommands } = await jiti.import("../commands/catalog.ts");
  const rows = await menuCommands(
    [{ name: "home-demo", description: "", builtin: false, source: "user" }],
    home,
    {
      CLAUDE_CONFIG_DIR: "",
      HOME: process.env.HOME ?? "",
      USERPROFILE: process.env.USERPROFILE ?? "",
    },
  );
  assert.equal(rows.find((row) => row.name === "home-demo")?.source, "custom");
});
