import assert from "node:assert/strict";
import { mkdtemp, readFile, realpath, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { randomUUID } from "node:crypto";
import test from "node:test";
import { createJiti } from "jiti";

test("session pin and archive metadata is atomic, validated and isolated from settings", async (t) => {
  const root = await realpath(await mkdtemp(join(tmpdir(), "claude-ui-state-")));
  const previousHome = process.env.HOME;
  const previousProfile = process.env.USERPROFILE;
  process.env.HOME = root;
  process.env.USERPROFILE = root;
  globalThis.__claudeWebUiStateQueue = undefined;
  t.after(async () => {
    if (previousHome === undefined) delete process.env.HOME;
    else process.env.HOME = previousHome;
    if (previousProfile === undefined) delete process.env.USERPROFILE;
    else process.env.USERPROFILE = previousProfile;
    globalThis.__claudeWebUiStateQueue = undefined;
    await rm(root, { recursive: true, force: true, maxRetries: 8, retryDelay: 100 });
  });
  const jiti = createJiti(import.meta.url, { alias: { "@": process.cwd() }, interopDefault: true });
  const { GET, POST } = await jiti.import("./route.ts");
  const { getClaudeUiState, removeClaudeUiState, updateClaudeUiState, claudeUiStatePath } = await jiti.import(
    "../../../../lib/claude-ui-state.ts",
  );
  const request = (method, body, headers = {}) =>
    (method === "GET" ? GET : POST)(
      new Request("http://localhost:30142/api/claude/ui-state", {
        method,
        headers: { host: "localhost:30142", "x-claude-web": "1", ...headers },
        ...(body !== undefined && { body: JSON.stringify(body) }),
      }),
    );
  const id = randomUUID();
  const second = randomUUID();

  assert.deepEqual(await (await request("GET")).json(), { pinned: [], archived: [] });
  assert.equal((await request("GET", undefined, { "x-claude-web": "0" })).status, 403);
  assert.equal((await request("POST", { action: "pin", id }, { origin: "http://evil.example" })).status, 403);
  assert.equal((await request("POST", { action: "pin", id: "not-a-uuid" })).status, 400);
  assert.equal((await request("POST", { action: "delete", id })).status, 400);

  assert.deepEqual(await (await request("POST", { action: "pin", id })).json(), {
    pinned: [id],
    archived: [],
  });
  assert.deepEqual(await (await request("POST", { action: "pin", id })).json(), {
    pinned: [id],
    archived: [],
  });
  assert.deepEqual(await (await request("POST", { action: "archive", id })).json(), {
    pinned: [id],
    archived: [id],
  });
  assert.equal(claudeUiStatePath(), join(root, ".claude-web", "ui-state.json"));
  assert.deepEqual(JSON.parse(await readFile(claudeUiStatePath(), "utf8")), {
    version: 1,
    pinned: [id],
    archived: [id],
  });
  await assert.rejects(readFile(join(root, ".claude", "settings.json"), "utf8"), { code: "ENOENT" });

  assert.deepEqual(await (await request("POST", { action: "unpin", id })).json(), {
    pinned: [],
    archived: [id],
  });
  assert.deepEqual(await (await request("POST", { action: "unarchive", id })).json(), {
    pinned: [],
    archived: [],
  });

  await Promise.all(Array.from({ length: 20 }, () => updateClaudeUiState("pin", randomUUID())));
  assert.equal((await getClaudeUiState()).pinned.length, 20);
  await updateClaudeUiState("pin", second);
  await updateClaudeUiState("archive", second);
  await removeClaudeUiState(second.toUpperCase());
  assert.equal((await getClaudeUiState()).pinned.includes(second), false);
  assert.equal((await getClaudeUiState()).archived.includes(second), false);

  await writeFile(claudeUiStatePath(), JSON.stringify({ pinned: [id.toUpperCase(), id] }));
  assert.deepEqual((await getClaudeUiState()).pinned, [id]);
  assert.deepEqual((await updateClaudeUiState("archive", id.toUpperCase())).archived, [id]);
  await writeFile(claudeUiStatePath(), "{broken");
  assert.deepEqual(await getClaudeUiState(), { pinned: [], archived: [] });
  await updateClaudeUiState("pin", id);
  assert.deepEqual((await getClaudeUiState()).pinned, [id]);
});
