import test from "node:test";
import assert from "node:assert/strict";
import { mkdir, mkdtemp, realpath, rm, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { tmpdir } from "node:os";
import { randomUUID } from "node:crypto";
import { createJiti } from "jiti";
import { Transcript } from "./messages.ts";

test("SDK-selected command output chain stays isolated in transcript, exports and search", async (t) => {
  const root = await realpath(await mkdtemp(join(tmpdir(), "claude-chain-")));
  const config = join(root, ".claude");
  for (const key of ["HOME", "USERPROFILE", "CLAUDE_CONFIG_DIR"]) {
    const old = process.env[key];
    process.env[key] = key === "CLAUDE_CONFIG_DIR" ? config : root;
    t.after(() => {
      if (old === undefined) delete process.env[key];
      else process.env[key] = old;
    });
  }
  t.after(() => rm(root, { recursive: true, force: true }));
  const cwd = join(root, "project");
  const dir = join(config, "projects", cwd.replace(/[^a-zA-Z0-9]/g, "-"));
  await mkdir(dir, { recursive: true });
  await mkdir(cwd);
  const id = randomUUID();
  const jiti = createJiti(import.meta.url, { alias: { "@": process.cwd() }, interopDefault: true });
  const { commandHistory } = await jiti.import("@/lib/claude-history.ts");
  const { searchClaudeSessions } = await jiti.import("@/lib/claude-search.ts");
  const { POST } = await jiti.import("./session/route.ts");
  const records = [];
  function add(parent, text, output = false) {
    const row = {
      uuid: randomUUID(),
      parentUuid: parent?.uuid ?? null,
      cwd,
      sessionId: id,
      version: "2.1.358",
      isSidechain: false,
      userType: "external",
      timestamp: new Date(Date.now() + records.length * 1000).toISOString(),
      ...(output
        ? {
            type: "system",
            subtype: "local_command",
            content: "<local-command-stdout>" + text + "</local-command-stdout>",
          }
        : { type: "user", message: { role: "user", content: text } }),
    };
    records.push(row);
    return row;
  }
  const start = add(null, "first input");
  const command = add(
    start,
    "<command-name>/cost</command-name><command-message>cost</command-message><command-args></command-args>",
  );
  command.rowSource = "local";
  async function check(selected, outputs) {
    const uuids = [start, command, ...selected].map((row) => row.uuid);
    await writeFile(join(dir, id + ".jsonl"), records.map((v) => JSON.stringify(v)).join("\n") + "\n");
    const log = new Transcript();
    for (const row of await commandHistory(id, cwd)) log.accept(row.type, row.message, row.uuid);
    const transcript = log.finish();
    assert.equal(transcript[1].text, "/cost");
    assert.deepEqual(
      transcript.map((m) => m.uuid),
      uuids,
    );
    assert.deepEqual(
      transcript.filter((m) => m.commandOutput).map((m) => m.text),
      outputs,
    );
    for (const format of ["markdown", "json"]) {
      const response = await POST(
        new Request("http://localhost:30142/api/claude/session", {
          method: "POST",
          headers: { host: "localhost:30142", "x-claude-web": "1" },
          body: JSON.stringify({ action: "export", format, id, cwd }),
        }),
      );
      const text = await response.text();
      assert.equal(response.status, 200, text);
      assert.deepEqual(text.match(/chainoutput\w+/g) ?? [], outputs);
      if (format === "json")
        assert.deepEqual(
          JSON.parse(text).messages.map((m) => m.uuid),
          uuids,
        );
    }
    // Exercise both the warm in-memory cache and a cold read of the persisted filter.
    for (let i = 0; i < 3; i++) {
      const result = await searchClaudeSessions("chainoutput", false);
      assert.deepEqual(result.matches.map((m) => m.snippet).sort(), [...outputs].sort());
      if (i === 1) globalThis.__claudeWebSearchCache.clear();
    }
  }
  const a = add(command, "chainoutputA", true);
  await check([a], ["chainoutputA"]);
  const second = add(a, "chainoutputA2", true);
  await check([a, second], ["chainoutputA", "chainoutputA2"]);
  const follow = add(second, "follow A");
  await check([a, second, follow], ["chainoutputA", "chainoutputA2"]);
  const b = add(command, "chainoutputB", true);
  await check([b], ["chainoutputB"]);
  const followB = add(b, "follow B");
  await check([b, followB], ["chainoutputB"]);
  const back = add(follow, "back to A");
  await check([a, second, follow, back], ["chainoutputA", "chainoutputA2"]);
  const noOutput = add(command, "skip outputs");
  await check([noOutput], []);
});
