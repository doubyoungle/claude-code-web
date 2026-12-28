// Run in a dedicated process. Optionally pass two source trees to interleave runs.
import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { randomUUID } from "node:crypto";
import { subscribe, unsubscribe } from "node:diagnostics_channel";
import { mkdirSync, mkdtempSync, realpathSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { createJiti } from "jiti";

const trees = process.argv.length > 2 ? process.argv.slice(2) : ["."];
const root = realpathSync(mkdtempSync(join(tmpdir(), "cc-metrics-")));
const versions = trees.map((tree) => ({
  tree,
  jiti: createJiti(import.meta.url, { alias: { "@": resolve(tree) } }),
  samples: { first: [], repeat: [] },
  calls: [],
  timeouts: 0,
}));
process.env.CLAUDE_CONFIG_DIR = join(root, "config");
process.env.GIT_CONFIG_NOSYSTEM = "1";
process.env.GIT_CONFIG_GLOBAL = join(root, "no-global-config");

async function gitMetrics() {
  for (const version of versions) {
    version.git = await version.jiti.import("@/lib/git-changes.ts");
  }
  let active;
  const capture = ({ process: child }) => {
    if (!active) return;
    const calls = active.calls;
    child.once("spawn", () => calls.push(child.spawnargs));
  };
  subscribe("child_process", capture);
  for (let trial = 0; trial < 10; trial++) {
    for (const version of trial % 2 ? versions.toReversed() : versions) {
      const cwd = join(root, "repo-" + trial + "-" + versions.indexOf(version));
      mkdirSync(cwd);
      const git = (...args) => execFileSync("git", ["-C", cwd, ...args]);
      git("init", "-q");
      for (let i = 0; i < 2000; i++) writeFileSync(join(cwd, i + ".txt"), "base\n");
      git("add", ".");
      git("-c", "user.name=test", "-c", "user.email=test@example.invalid", "commit", "-qm", "base");
      for (let i = 0; i < 20; i++) writeFileSync(join(cwd, i + ".txt"), "modified\n");
      for (let run = 0; run < 5; run++) {
        active = version;
        const start = performance.now();
        try {
          const status = await version.git.getGitStatus(cwd, new AbortController().signal);
          // Include slow paths that catch a timed-out child and return partial data.
          if (performance.now() - start >= 10000) {
            version.timeouts++;
            continue;
          }
          assert.equal(status.additions, 20);
          assert.equal(status.deletions, 20);
          assert.equal(status.files.length, 20);
          version.samples[run ? "repeat" : "first"].push(performance.now() - start);
        } catch (error) {
          if (!error.killed || performance.now() - start < 9900) throw error;
          version.timeouts++;
        } finally {
          active = undefined;
        }
      }
    }
  }
  unsubscribe("child_process", capture);
  for (const { tree, samples, timeouts, calls } of versions) {
    console.log(tree);
    assert.ok(calls.length > 0, "Git subprocess observation unavailable");
    for (const args of calls) assert.ok(args.includes("core.fsmonitor=false"));
    console.log("Git children with fsmonitor disabled", calls.length);
    for (const [phase, ms] of Object.entries(samples)) {
      ms.sort((a, b) => a - b);
      const percentile = (p) => ms[Math.ceil(ms.length * p) - 1]?.toFixed(2);
      console.log(phase, { n: ms.length, medianMs: percentile(0.5), p95Ms: percentile(0.95) });
    }
    console.log({ timeouts, total: 50 });
  }
}

async function logMetrics(jiti) {
  const { commandHistory } = await jiti.import("@/lib/claude-history.ts");
  const cwd = join(root, "project");
  mkdirSync(cwd, { recursive: true });
  const dir = join(process.env.CLAUDE_CONFIG_DIR, "projects", cwd.replace(/[^a-zA-Z0-9]/g, "-"));
  mkdirSync(dir, { recursive: true });
  for (const late of [false, true]) {
    const sessionId = randomUUID();
    const base = { cwd, sessionId, timestamp: new Date().toISOString(), isSidechain: false };
    const command = {
      ...base, type: "user", parentUuid: null, uuid: randomUUID(),
      message: { role: "user", content: "<command-name>/compact</command-name>" },
    };
    const output = {
      ...base, type: "system", subtype: "local_command", parentUuid: command.uuid, uuid: randomUUID(),
      content: "<local-command-stdout>fixture output</local-command-stdout>",
    };
    const rows = Array.from({ length: 128 }, (_, i) => {
      const type = i % 2 ? "api-request-blob" : "api-request-shape";
      const payload = { metricRow: i, body: "x".repeat(131072) + "<command-name>" };
      return JSON.stringify(late ? { ...payload, type } : { type, ...payload });
    });
    const tail = { ...command, parentUuid: output.uuid, uuid: randomUUID(), message: { role: "user", content: "next" } };
    writeFileSync(join(dir, sessionId + ".jsonl"), [...rows, ...[command, output, tail].map((v) => JSON.stringify(v))].join("\n") + "\n");
    const original = JSON.parse;
    let parsed = 0, bytes = 0, outputs = 0;
    // Include only our native history pass, excluding the SDK's initial branch selection.
    JSON.parse = function (text, ...args) {
      if (typeof text === "string" && new Error().stack.includes("nativeRows")) {
        if (text.includes('"metricRow"')) {
          parsed++;
          bytes += Buffer.byteLength(text);
        }
        if (text.includes("fixture output")) outputs++;
      }
      return original(text, ...args);
    };
    try {
      const result = await commandHistory(sessionId, cwd);
      assert.ok(JSON.stringify(result).includes("fixture output"));
      assert.equal(outputs, 1, "nativeRows measurement missing");
      console.log({ late, parsed, bytes });
    } finally {
      JSON.parse = original;
    }
  }
}

try {
  for (const { tree, jiti } of versions) {
    console.log(tree);
    await logMetrics(jiti);
  }
  await gitMetrics();
} finally {
  rmSync(root, { recursive: true, force: true });
}
