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
