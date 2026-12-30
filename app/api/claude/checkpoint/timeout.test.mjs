import assert from "node:assert/strict";
import fs from "node:fs/promises";
import { writeFileSync } from "node:fs";
import { randomUUID } from "node:crypto";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test from "node:test";
import { createJiti } from "jiti";

function deferred() {
  let resolve;
  const promise = new Promise((done) => {
    resolve = done;
  });
  return { promise, resolve };
}

test("confirmed checkpoint restore gets its own long timeout and still releases the lock", async (t) => {
  const root = await fs.realpath(await fs.mkdtemp(join(tmpdir(), "claude-checkpoint-timeout-")));
  const vars = {
    HOME: root,
    USERPROFILE: root,
    CLAUDE_CONFIG_DIR: join(root, ".claude"),
    CLAUDE_WEB_CLI: process.execPath,
  };
  const old = { ...process.env };
  Object.assign(process.env, vars);
  t.after(async () => {
    for (const key of Object.keys(vars))
      if (old[key] === undefined) delete process.env[key];
      else process.env[key] = old[key];
    delete globalThis.__checkpointTimeoutTest;
    await fs.rm(root, { recursive: true, force: true, maxRetries: 8, retryDelay: 100 });
  });

  const cwd = join(root, "project");
  await fs.mkdir(cwd);
  await fs.mkdir(vars.CLAUDE_CONFIG_DIR, { recursive: true });
  await fs.writeFile(
    join(vars.CLAUDE_CONFIG_DIR, "settings.json"),
    JSON.stringify({ env: { ANTHROPIC_BASE_URL: "http://127.0.0.1:1", ANTHROPIC_AUTH_TOKEN: "fixture" } }),
  );
  const id = randomUUID();
  const uuid = randomUUID();
  const time = new Date().toISOString();
  const user = {
    parentUuid: null,
    isSidechain: false,
    userType: "external",
    cwd,
    sessionId: id,
    version: "2.1.358",
    type: "user",
    message: { role: "user", content: "Hello" },
    uuid,
    timestamp: time,
  };
  const snapshot = {
    type: "file-history-snapshot",
    messageId: uuid,
    snapshot: {
      messageId: uuid,
      trackedFileBackups: { "demo.txt": { backupFileName: null, version: 1, backupTime: time } },
      timestamp: time,
    },
    isSnapshotUpdate: false,
  };
  const transcriptDir = join(vars.CLAUDE_CONFIG_DIR, "projects", cwd.replace(/[^a-zA-Z0-9]/g, "-"));
  await fs.mkdir(transcriptDir, { recursive: true });
  await fs.writeFile(join(transcriptDir, id + ".jsonl"), [snapshot, user].map((row) => JSON.stringify(row)).join("\n") + "\n");
  const filePath = join(cwd, "demo.txt");
  await fs.writeFile(filePath, "new");

  const state = (globalThis.__checkpointTimeoutTest = {
    cwd,
    uuid,
    filePath,
    message: { uuid, type: "user", message: { role: "user", content: "Hello" } },
    slowDryRunMs: 0,
    onRestoreStart: null,
    releaseRestore: null,
    restoreSignal: null,
  });
  const mockPath = join(root, "mock-sdk.mjs");
  writeFileSync(
    mockPath,
    `const state = globalThis.__checkpointTimeoutTest;
export async function getSessionInfo() {
  return { sessionId: ${JSON.stringify(id)}, cwd: state.cwd };
}
export async function getSessionMessages() {
  return [state.message];
}
export function query({ options }) {
  const signal = options.abortController?.signal;
  return {
    async rewindFiles(_uuid, phase) {
      if (phase?.dryRun) {
        await state.onPreview?.();
        if (state.slowDryRunMs) {
          await new Promise((resolve, reject) => {
            const abort = () => reject(Object.assign(new Error("aborted"), { name: "AbortError" }));
            if (signal?.aborted) return abort();
            const timer = setTimeout(resolve, state.slowDryRunMs);
            signal?.addEventListener("abort", () => { clearTimeout(timer); abort(); }, { once: true });
          });
        }
        return { canRewind: true, filesChanged: [state.filePath], insertions: 1, deletions: 0 };
      }
      state.restoreSignal = signal ?? null;
      state.onRestoreStart?.();
      return await new Promise((resolve, reject) => {
        const abort = () => reject(Object.assign(new Error("aborted"), { name: "AbortError" }));
        if (signal?.aborted) return abort();
        signal?.addEventListener("abort", abort, { once: true });
        state.releaseRestore = () =>
          resolve({ canRewind: true, filesChanged: [state.filePath], insertions: 1, deletions: 0 });
      });
    },
    close() {},
  };
}
`,
  );

  const jiti = createJiti(import.meta.url, {
    alias: { "@": process.cwd(), "@anthropic-ai/claude-agent-sdk": mockPath },
    interopDefault: true,
  });
  const timeouts = await jiti.import("./timeouts.ts");
  const route = await jiti.import("./route.ts");
  const { allowFileRoot } = await jiti.import("@/lib/file-access");
  const { registry } = await jiti.import("../permissions.ts");
  allowFileRoot(cwd);
  assert.equal(timeouts.CHECKPOINT_PREVIEW_TIMEOUT_MS, 30_000);
  assert.equal(timeouts.CHECKPOINT_RESTORE_TIMEOUT_MS, 5 * 60_000);
  const originalTimeouts = { ...timeouts.checkpointTimeouts };
  t.after(() => Object.assign(timeouts.checkpointTimeouts, originalTimeouts));

  const request = (action, confirm) =>
    route.POST(
      new Request("http://localhost:30142/api/claude/checkpoint", {
        method: "POST",
        headers: { host: "localhost:30142", "x-claude-web": "1" },
        body: JSON.stringify({ id, cwd, uuid, action, ...(confirm ? { confirm } : {}) }),
      }),
    );
  const preview = await (await request("preview")).json();
  assert.equal(typeof preview.fingerprint, "string");

  // A CLI turn can start after the initial busy check, while the SDK prepares the preview.
  const markers = join(vars.CLAUDE_CONFIG_DIR, "sessions");
  await fs.mkdir(markers, { recursive: true });
  const marker = join(markers, process.pid + ".json");
  state.onPreview = () => fs.writeFile(marker, JSON.stringify({ pid: process.pid, sessionId: id, status: "busy" }));
  const busy = await request("restore", preview.fingerprint);
  assert.equal(busy.status, 409);
  assert.match((await busy.json()).error, /CLI/);
  assert.equal(state.restoreSignal, null);
  assert.equal(registry.active.has(id), false);
  state.onPreview = null;
  await fs.rm(marker);

  // Keep real filesystem work out of the timeout budget. Only advance the
  // clock once the mock SDK has entered the confirmed restore phase.
  t.mock.timers.enable({ apis: ["setTimeout"] });
  let started = deferred();
  state.onRestoreStart = started.resolve;
  let pending = request("restore", preview.fingerprint);
  await started.promise;
  t.mock.timers.tick(timeouts.CHECKPOINT_PREVIEW_TIMEOUT_MS + 1);
  assert.equal(state.restoreSignal.aborted, false);
  state.releaseRestore();
  assert.equal((await pending).status, 200);
  assert.equal(registry.active.has(id), false);

  // Its own timeout still aborts the restore and releases the session lock.
  started = deferred();
  state.onRestoreStart = started.resolve;
  state.releaseRestore = null;
  pending = request("restore", preview.fingerprint);
  await started.promise;
  t.mock.timers.tick(timeouts.CHECKPOINT_RESTORE_TIMEOUT_MS);
  assert.equal((await pending).status, 500);
  assert.equal(state.restoreSignal.aborted, true);
  assert.equal(registry.active.has(id), false);

  // Before the fingerprint confirmation, the preview phase keeps the short timeout.
  t.mock.timers.reset();
  Object.assign(timeouts.checkpointTimeouts, { preview: 30, restore: 800 });
  state.slowDryRunMs = 300;
  let restoreStarted = false;
  state.onRestoreStart = () => {
    restoreStarted = true;
  };
  assert.equal((await request("restore", preview.fingerprint)).status, 500);
  assert.equal(restoreStarted, false);
  assert.equal(registry.active.has(id), false);
  state.slowDryRunMs = 0;
  state.onRestoreStart = null;
});
