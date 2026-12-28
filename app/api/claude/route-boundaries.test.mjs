import test from "node:test";
import assert from "node:assert/strict";
import { createJiti } from "jiti";
import { mkdtemp, rm, realpath } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
const jiti = createJiti(import.meta.url, { alias: { "@": process.cwd() } });
const headers = { host: "localhost:30142", "x-claude-web": "1" };
test("command catalog requires an authorized project and handles malformed input", async (t) => {
  const cwd = await realpath(await mkdtemp(join(tmpdir(), "commands-access-")));
  t.after(() => rm(cwd, { recursive: true, force: true }));
  const { POST } = await jiti.import("./commands/route.ts");
  const call = async (body) =>
    (await POST(new Request("http://localhost:30142/api/claude/commands", { method: "POST", headers, body })))
      .status;
  assert.equal(await call("null"), 400);
  assert.equal(await call("{"), 400);
  assert.equal(await call(JSON.stringify({ cwd: join(cwd, "missing"), trusted: true })), 400);
  assert.equal(await call(JSON.stringify({ cwd, trusted: true })), 403);
});
test("watch reader cancellation cleans up without closing twice", async (t) => {
  const config = process.env.CLAUDE_CONFIG_DIR;
  const cwd = await mkdtemp(join(tmpdir(), "watch-cancel-"));
  process.env.CLAUDE_CONFIG_DIR = cwd;
  t.after(async () => {
    if (config === undefined) delete process.env.CLAUDE_CONFIG_DIR;
    else process.env.CLAUDE_CONFIG_DIR = config;
    await rm(cwd, { recursive: true, force: true });
  });
  const { GET } = await jiti.import("./watch/route.ts");
  const ctrl = new AbortController();
  const response = GET(
    new Request("http://localhost:30142/api/claude/watch", { headers, signal: ctrl.signal }),
  );
  const reader = response.body.getReader();
  await reader.read();
  await reader.cancel();
  ctrl.abort();
});
test("checkpoint diffs omit credentials and private keys", async () => {
  const { previewFiles } = await jiti.import("./checkpoint/history.ts");
  const paths = [".aws/credentials", "id_rsa", "id_ed25519", "credentials.json", ".kube/config"];
  assert.deepEqual(
    await previewFiles(
      "test",
      tmpdir(),
      paths,
      Object.fromEntries(paths.map((p) => [p, { backupFileName: null }])),
    ),
    paths.map(() => null),
  );
});

test("alias discovery rejects unauthorized, busy, mismatched and cancelled submissions before CLI", {
  skip: process.platform === "win32",
}, async (t) => {
  const { writeFile, readFile } = await import("node:fs/promises");
  const { randomUUID } = await import("node:crypto");
  const cwd = await realpath(await mkdtemp(join(tmpdir(), "alias-guard-")));
  const executable = join(cwd, "fake-cli");
  const calls = join(cwd, "calls");
  await writeFile(executable, '#!/bin/sh\necho called >> "$CLAUDE_CONFIG_DIR/calls"\nexit 1\n', { mode: 0o700 });
  const overrides = { CLAUDE_CONFIG_DIR: cwd, CLAUDE_WEB_AUTH: "native", CLAUDE_WEB_CLI: executable };
  for (const [name, value] of Object.entries(overrides)) {
    const old = process.env[name];
    process.env[name] = value;
    t.after(() => {
      if (old === undefined) delete process.env[name];
      else process.env[name] = old;
    });
  }
  t.after(() => rm(cwd, { recursive: true, force: true }));
  const { POST } = await jiti.import("./route.ts");
  const checkpoint = await jiti.import("./checkpoint/route.ts");
  const { allowFileRoot } = await jiti.import("@/lib/file-access");
  const { registry } = await jiti.import("./permissions.ts");
  const { cancelSubmission } = await jiti.import("./tasks/store.ts");
  const id = randomUUID();
  const call = (extra = {}, key = randomUUID(), handler = POST) =>
    handler(new Request("http://localhost:30142/api/claude", {
      method: "POST", headers: { ...headers, "x-claude-request": key },
      body: JSON.stringify({ cwd, trusted: true, prompt: "/auto-compact 50k", ...extra }),
    }));
  assert.equal((await call()).status, 403);
  assert.equal((await call({ id, uuid: randomUUID(), action: "timeline" }, randomUUID(), checkpoint.POST)).status, 403);
  allowFileRoot(cwd);
  registry.active.add(id);
  try {
    assert.equal((await call({ id })).status, 409);
  } finally {
    registry.active.delete(id);
  }
  assert.equal((await call({ id })).status, 404);
  const key = randomUUID();
  cancelSubmission(key);
  assert.equal((await call({}, key)).status, 409);
  await assert.rejects(readFile(calls), { code: "ENOENT" });
  const failed = await call();
  assert.equal(failed.status, 503);
  assert.match((await failed.json()).error, /重试/);
  assert.equal((await readFile(calls, "utf8")).trim(), "called");
  // An in-progress discovery must be interrupted, not left holding the
  // session until its 10 second timeout. No user turn may start afterwards.
  await writeFile(executable, '#!/usr/bin/env node\nrequire("node:fs").writeFileSync(' +
    JSON.stringify(calls) + ', "discovering");\nprocess.stdin.resume();\n');
  const delayedKey = randomUUID();
  const delayed = call({}, delayedKey);
  for (let i = 0; i < 200 && (await readFile(calls, "utf8")) !== "discovering"; i++)
    await new Promise((resolve) => setTimeout(resolve, 20));
  assert.equal(await readFile(calls, "utf8"), "discovering");
  assert.ok(cancelSubmission(delayedKey));
  const cancelled = await delayed;
  assert.equal(cancelled.status, 409);
  assert.equal((await cancelled.json()).error, "提交已取消");
  assert.equal(registry.active.size, 0);
  // Simulate the SDK handshake and record only fixture user inputs. A project
  // command wins over the built-in spelling, including for a multipart prompt.
  for (const custom of [true, false]) {
    await writeFile(executable, `#!/usr/bin/env node
const fs = require("node:fs");
require("node:readline").createInterface({input: process.stdin}).on("line", line => {
  const msg = JSON.parse(line);
  if (msg.type === "control_request") {
    const commands = ${custom} ? [{name:"auto-compact",description:"fixture",argumentHint:""}] : [];
    console.log(JSON.stringify({type:"control_response",response:{
      subtype:"success",request_id:msg.request_id,response:{commands,settings_applied:true,hooks_applied:true,hook_on_failure_supported:true}
    }}));
  }
  if (msg.type === "user") {
    fs.writeFileSync(${JSON.stringify(calls)}, JSON.stringify(msg.message.content));
    const banner = { type: "system", subtype: "informational", level: "notice",
      content: "fixture-output", session_id: "${id}", uuid: "${randomUUID()}" };
    const emit = value => console.log(JSON.stringify(value));
    emit(banner);
    emit(banner);
    emit({...banner, level:"info", uuid:"${randomUUID()}"});
    emit({...banner, level:"warning", uuid:"${randomUUID()}"});
    emit({type:"result",subtype:"success",session_id:banner.session_id,
      uuid:${custom ? "banner.uuid" : JSON.stringify(randomUUID())},
      is_error:false, local_command:"fixture", result:banner.content});
  }
});
`);
    const attachments = [{ name: "note.txt", mimeType: "text/plain", data: "YQ==" }];
    const response = await call({ attachments, toolPreset: "readonly" });
    assert.equal(response.status, 200);
    const events = (await response.text()).trim().split("\n").map(line=>JSON.parse(line));
    const outputs = events.filter(event=>event.delta === "fixture-output");
    assert.equal(outputs.length, custom ? 2 : 3);
    assert.equal(outputs[1].commandError, true);
    assert.equal(events.at(-1).done, true);
    const parts = JSON.parse(await readFile(calls, "utf8"));
    assert.match(parts[0].text, /note.txt/);
    assert.equal(parts.at(-1).text, custom ? "/auto-compact 50k" : "/autocompact 50k");
  }
});

test("direct CLI commands still require trusted, authorized projects and reject guarded commands", async (t) => {
  const cwd = await realpath(await mkdtemp(join(tmpdir(), "direct-command-access-")));
  t.after(() => rm(cwd, { recursive: true, force: true }));
  const { POST } = await jiti.import("./route.ts");
  function submit(prompt, trusted) {
    return POST(new Request("http://localhost:30142/api/claude", {
      method: "POST", headers, body: JSON.stringify({ cwd, prompt, trusted, directCliCommand: true }),
    }));
  }
  assert.equal((await submit("/clear", true)).status, 400);
  assert.equal((await submit("/compact", true)).status, 400);
  assert.equal((await submit("/plugin:review args", false)).status, 403);
  assert.equal((await submit("/plugin:review args", true)).status, 403);
});
