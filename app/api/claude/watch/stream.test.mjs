import test from "node:test";
import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { createJiti } from "jiti";
const config = await mkdtemp(join(tmpdir(), "claude-watch-stream-"));
const previousConfig = process.env.CLAUDE_CONFIG_DIR;
process.env.CLAUDE_CONFIG_DIR = config;
test.after(async () => {
  if (previousConfig === undefined) delete process.env.CLAUDE_CONFIG_DIR;
  else process.env.CLAUDE_CONFIG_DIR = previousConfig;
  await rm(config, { recursive: true, force: true });
});
const jiti = createJiti(import.meta.url, { alias: { "@": process.cwd() } });
const { GET } = await jiti.import("./route.ts");
const { completeJob, publish, startJob } = await jiti.import("../tasks/store.ts");

test("a slow watch closes its bounded stream without changing authoritative task state", async () => {
  const id = randomUUID();
  const request = new AbortController();
  const response = GET(new Request("http://localhost:30142/api/claude/watch?id=" + id, {
    headers: { host: "localhost:30142", "x-claude-web": "1" }, signal: request.signal,
  }));
  const job = startJob(id, "/fixture", [], "fixture", new AbortController());
  try {
    for (let turn = 0; turn < 80; turn++) publish(job, { mode: "default", model: "m".repeat(65536) + turn });
    const reader = response.body.getReader();
    let total = 0;
    try {
      for (let i = 0; i < 83; i++) {
        const item = await reader.read();
        if (item.done) break;
        total += item.value.byteLength;
        if (total > 4 * 1024 * 1024) break;
      }
      assert.ok(total > 0 && total <= 4 * 1024 * 1024, String(total));
      assert.ok(job.info.actual.model.endsWith("79"));
    } finally {
      await reader.cancel();
    }
  } finally {
    request.abort();
    completeJob(job);
  }
});
