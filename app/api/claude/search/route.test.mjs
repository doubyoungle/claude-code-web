import assert from "node:assert/strict";
import { appendFile, mkdtemp, mkdir, realpath, rm, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { tmpdir } from "node:os";
import { randomUUID } from "node:crypto";
import test from "node:test";
import { createJiti } from "jiti";

test("full-text search covers messages, tools, titles and project paths without leaking secrets", async (t) => {
  const root = await realpath(await mkdtemp(join(tmpdir(), "claude-search-fixture-")));
  const config = join(root, ".claude");
  const cwd = join(root, "project-dir");
  await mkdir(cwd, { recursive: true });
  const old = {
    HOME: process.env.HOME,
    USERPROFILE: process.env.USERPROFILE,
    CLAUDE_CONFIG_DIR: process.env.CLAUDE_CONFIG_DIR,
  };
  process.env.HOME = root;
  process.env.USERPROFILE = root;
  process.env.CLAUDE_CONFIG_DIR = config;
  globalThis.__claudeWebUiStateQueue = undefined;
  globalThis.__claudeWebSearchCache = undefined;
  t.after(async () => {
    for (const key of ["HOME", "USERPROFILE", "CLAUDE_CONFIG_DIR"]) {
      if (old[key] === undefined) delete process.env[key];
      else process.env[key] = old[key];
    }
    globalThis.__claudeWebUiStateQueue = undefined;
    globalThis.__claudeWebSearchCache = undefined;
    await rm(root, { recursive: true, force: true, maxRetries: 8, retryDelay: 100 });
  });

  const id = randomUUID();
  const uuid = () => randomUUID();
  const now = new Date().toISOString();
  const sessionDir = join(config, "projects", cwd.replace(/[^a-zA-Z0-9]/g, "-"));
  await mkdir(sessionDir, { recursive: true });
  const base = {
    isSidechain: false,
    userType: "external",
    cwd,
    sessionId: id,
    version: "2.1.358",
    timestamp: now,
  };
  const user = {
    ...base,
    type: "user",
    parentUuid: null,
    uuid: uuid(),
    message: {
      role: "user",
      content: "Alpha 猫 项目说明 <system-reminder>HIDDEN_REMINDER</system-reminder>",
    },
  };
  const assistant = {
    ...base,
    type: "assistant",
    parentUuid: user.uuid,
    uuid: uuid(),
    message: {
      role: "assistant",
      content: [
        { type: "text", text: "Beta assistant answer zebra" },
        { type: "tool_use", id: "tool-1", name: "Bash", input: { command: "echo gamma" } },
      ],
    },
  };
  const toolResult = {
    ...base,
    type: "user",
    parentUuid: assistant.uuid,
    uuid: uuid(),
    message: {
      role: "user",
      content: [
        {
          type: "tool_result",
          tool_use_id: "tool-1",
          content: "Delta tool output API_KEY=super-secret-value-1234 Bearer sk-ant-abcdefghijklmnop",
        },
      ],
    },
  };
  const notification = {
    ...base,
    type: "user",
    parentUuid: toolResult.uuid,
    uuid: uuid(),
    message: {
      role: "user",
      content:
        "<task-notification><task-id>x</task-id><status>completed</status><summary>HIDDEN_NOTIFICATION</summary></task-notification>",
    },
  };
  await writeFile(
    join(sessionDir, id + ".jsonl"),
    [user, assistant, toolResult, notification].map((row) => JSON.stringify(row) + "\n").join(""),
  );

  const jiti = createJiti(import.meta.url, { alias: { "@": process.cwd() }, interopDefault: true });
  const sdk = await jiti.import("@anthropic-ai/claude-agent-sdk");
  await sdk.renameSession(id, "Searchable Title 星标", { dir: cwd });
  const { GET } = await jiti.import("./route.ts");
  const { updateClaudeUiState } = await jiti.import("../../../../lib/claude-ui-state.ts");
  const search = async (query, extra = {}, headers = {}) => {
    const response = await GET(
      new Request("http://localhost:30142/api/claude/search?" + new URLSearchParams({ q: query, ...extra }), {
        headers: { host: "localhost:30142", "x-claude-web": "1", ...headers },
      }),
    );
    return { status: response.status, body: await response.json() };
  };

  let result = await search("alpha");
  assert.equal(result.status, 200);
  assert(result.body.matches.some((m) => m.sessionId === id && m.kind === "user" && m.uuid === user.uuid));
  result = await search("beta zebra");
  assert(
    result.body.matches.some(
      (m) => m.sessionId === id && m.kind === "assistant" && m.uuid === assistant.uuid,
    ),
  );
  assert.equal(
    (await search("beta gamma")).body.matches.some(
      (m) => m.sessionId === id && m.kind !== "title" && m.kind !== "project",
    ),
    false,
  );
  result = await search("gamma");
  assert(
    result.body.matches.some(
      (m) => m.kind === "tool" && m.toolUseId === "tool-1" && m.uuid === assistant.uuid,
    ),
  );
  result = await search("delta");
  const tool = result.body.matches.find((m) => m.kind === "tool");
  assert.equal(tool.toolUseId, "tool-1");
  assert.match(tool.snippet, /密钥已隐藏/);
  assert(tool.snippet.length <= 152);
  assert.equal(JSON.stringify(result.body).includes("super-secret-value-1234"), false);
  assert.equal(JSON.stringify(result.body).includes("sk-ant-abcdefghijklmnop"), false);
  result = await search("Searchable Title");
  assert(result.body.matches.some((m) => m.kind === "title" && m.sessionId === id));
  result = await search("project-dir");
  assert(result.body.matches.some((m) => m.kind === "project" && m.sessionId === id));
  assert.equal((await search("HIDDEN_REMINDER")).body.matches.length, 0);
  assert.equal((await search("HIDDEN_NOTIFICATION")).body.matches.length, 0);

  // A cold query reuses the filter, then a CLI append must invalidate it.
  globalThis.__claudeWebSearchCache = undefined;
  assert.equal((await search("newmarkerxyz")).body.matches.length, 0);
  const appended = { ...user, parentUuid: notification.uuid, uuid: uuid(), message: {role:"user",content:"newmarkerxyz"} };
  await appendFile(join(sessionDir, id + ".jsonl"), JSON.stringify(appended) + "\n");
  assert((await search("newmarkerxyz")).body.matches.some(m=>m.uuid===appended.uuid));
  await updateClaudeUiState("archive", id);
  assert.equal(
    (await search("zebra")).body.matches.some((m) => m.sessionId === id),
    false,
  );
  assert((await search("zebra", { archived: "1" })).body.matches.some((m) => m.sessionId === id));
  assert.equal((await search("zebra", {}, { "x-claude-web": "0" })).status, 403);
  assert.equal((await search("")).status, 400);
  assert.equal((await search("x".repeat(201))).status, 400);
  assert.equal((await search("a b c d e f g h i")).status, 400);
  assert.equal((await search("zebra", { archived: "yes" })).status, 400);
});
