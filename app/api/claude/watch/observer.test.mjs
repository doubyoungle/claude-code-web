import { test } from "node:test";
import assert from "node:assert/strict";
import { mkdtemp, mkdir, writeFile, appendFile, rename, rm, realpath } from "node:fs/promises";
import { join } from "node:path";
import { tmpdir } from "node:os";
import { randomUUID } from "node:crypto";
import { observeSessions } from "./observer.ts";

test(
  "Claude watcher coalesces writes and detects moved transcripts and new projects",
  { timeout: 15000 },
  async (t) => {
    const root = await realpath(await mkdtemp(join(tmpdir(), "claude-watch-test-")));
    const dir = join(root, "one");
    await mkdir(dir);
    const id = randomUUID(),
      file = join(dir, id + ".jsonl");
    await writeFile(file, "existing");
    const observe = observeSessions(root, 1200);
    let emit;
    const next = () =>
      new Promise((resolve) => {
        emit = resolve;
      });
    const ready = next();
    const unsubscribe = observe((ids) => emit(ids));
    t.after(async () => {
      unsubscribe();
      await rm(root, { recursive: true, force: true, maxRetries: 8, retryDelay: 100 });
    });
    assert.equal(await ready, null);
    const changed = next();
    await writeFile(join(dir, "notes.txt"), "not a transcript");
    await appendFile(file, "more");
    assert.deepEqual(await changed, new Set([id]));
    const gone = next();
    await rename(file, file + ".bak");
    assert.deepEqual(await gone, new Set([id]));
    const added = next();
    const another = randomUUID();
    await mkdir(join(root, "two"));
    await writeFile(join(root, "two", another + ".jsonl"), "{}");
    assert.deepEqual(await added, new Set([another]));
  },
);
