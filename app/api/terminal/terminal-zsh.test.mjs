import assert from "node:assert/strict";
import { existsSync } from "node:fs";
import { mkdtemp, readFile, readdir, realpath, rm, writeFile } from "node:fs/promises";
import { createRequire } from "node:module";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test from "node:test";
import { setTimeout as pause } from "node:timers/promises";
import { createJiti } from "jiti";

const manager = await createJiti(import.meta.url, { alias: { "@": process.cwd() } }).import("../../../lib/terminal-manager.ts");
const mac = { skip: process.platform !== "darwin", timeout: 30000 };

async function until(condition, description) {
  const deadline = Date.now() + 5000;
  while (!condition()) {
    assert.ok(Date.now() < deadline, description);
    await pause(25);
  }
}

async function fixture(t, profile = "") {
  const home = await realpath(await mkdtemp(join(tmpdir(), "ccw '中文 $test-")));
  const temp = await mkdtemp("/tmp/ccw 'test-");
  const env = { HOME: home, TMPDIR: temp, ZDOTDIR: home, SHELL: "/bin/zsh", PATH: "/usr/bin:/bin", LANG: "en_US.UTF-8" };
  const previous = Object.fromEntries(Object.keys(env).map((key) => [key, process.env[key]]));
  Object.assign(process.env, env);
  let id;
  t.after(async () => {
    if (id) manager.killTerminal(id);
    for (const [key, value] of Object.entries(previous)) {
      if (value === undefined) delete process.env[key];
      else process.env[key] = value;
    }
    await rm(home, { recursive: true, force: true });
    await rm(temp, { recursive: true, force: true });
  });
  for (const name of [".zshenv", ".zprofile", ".zshrc", ".zlogin"]) {
    const verifyRestored = name === ".zshenv" ? '[[ "$HOME" = "$ZDOTDIR" ]] && ' : "";
    await writeFile(join(home, name), verifyRestored + "print -r -- " + name + ' >> "$HOME/order"\n' +
      (name === ".zshrc" ? "PROMPT='Ready-%?%# '\n" + profile : ""));
  }
  const dirs = async () => (await readdir(temp)).filter((name) => name.startsWith("ccw-zsh-")).map((name) => join(temp, name));
  function open() {
    id = manager.createTerminal(home, 180, 30);
    const record = globalThis.__claudeWebTerminals.get(id);
    const pid = record.pty.pid;
    return {
      record, pid,
      idle: () => record.zshPrompt.isIdle(pid),
      write: (data) => assert.equal(manager.writeTerminal(id, data), true),
      expire: async () => {
        clearTimeout(record.cleanupTimer);
        await manager.expireTerminal(id, record);
        return manager.hasTerminal(id);
      },
      close: () => manager.killTerminal(id),
    };
  }
  return { home, dirs, open };
}

test("macOS zsh preserves login files, ZLE plugins and same-process commands until the next prompt", mac, async (t) => {
  const { home, dirs, open } = await fixture(t, [
    'function zle-line-init { print init >> "$HOME/widgets" }',
    'function zle-line-finish { print finish >> "$HOME/widgets" }',
    "zle -N zle-line-init",
    "zle -N zle-line-finish",
  ].join("\n"));
  const { pid, record, idle, write, expire } = open();
  await until(idle, "first prompt");
  assert.equal((await dirs()).length, 1);
  assert.equal(await readFile(join(home, "order"), "utf8"), ".zshenv\n.zprofile\n.zshrc\n.zlogin\n");
  for (const [i, command] of ["read -t 30 reply", "zmodload zsh/zselect && zselect -t 3000", "vared -c reply"].entries()) {
    write("print -r -- STEP-" + i + "-$$; " + command + "\r");
    await until(() => record.backlog.includes("STEP-" + i + "-" + pid) && !idle(), command);
    assert.equal(await manager.terminalChecks.runsForegroundProgram(pid), false, "same process group");
    assert.equal(await expire(), true, command);
    assert.ok(record.cleanupTimer);
    write("\x03");
    await until(idle, "Ctrl+C returns to original prompt");
  }
  write("false\r");
  await until(() => record.backlog.includes("Ready-1%") && idle(), "custom prompt sees failure");
  assert.equal(await record.zshPrompt.confirmIdle(pid), true);
  write("print -r -- STATUS-$?-$$\r");
  await until(() => record.backlog.includes("STATUS-1-" + pid) && idle(), "original status and shell");
  assert.match(await readFile(join(home, "widgets"), "utf8"), /init\nfinish\ninit/);
  assert.equal(await expire(), false);
  await until(() => record.exited, "idle shell released");
  assert.deepEqual(await dirs(), []);
});

test("macOS zsh ignores a stale prompt when a plugin skips finish and clears preexec", mac, async (t) => {
  const { open, dirs } = await fixture(t, [
    "function zle-line-finish { return 1 }",
    "zle -N zle-line-finish",
    "function clear_hooks { preexec_functions=() }",
    "precmd_functions+=(clear_hooks)",
  ].join("\n"));
  const { record, pid, idle, write, expire } = open();
  await until(idle, "initial prompt");
  write("print -r -- TEST-$$; read -t 30 reply\r");
  await until(() => record.backlog.includes("TEST-" + pid), "read started");
  assert.equal(await expire(), true);
  write("answer\r");
  await until(idle, "new prompt");
  write("exit\r");
  await until(() => record.exited, "natural shell exit");
  assert.deepEqual(await dirs(), []);
  assert.equal(await expire(), false);
});

test("macOS zsh keeps a running key binding and ignores its late idle response", mac, async (t) => {
  const { home, open, dirs } = await fixture(t, [
    'function long_widget {',
    '  zmodload zsh/zselect',
    '  print -r -- $$ >| "$HOME/started"',
    '  while [[ ! -f "$HOME/release" ]]; do zselect -t 5; done',
    '  print -r -- $$ >| "$HOME/finished"',
    '}',
    'zle -N long_widget',
    "bindkey '^X^G' long_widget",
  ].join("\n"));
  const { pid, record, idle, write, expire } = open();
  await until(idle, "first prompt");
  write("\x18\x07");
  await until(() => existsSync(join(home, "started")), "key binding started");
  assert.equal(await manager.terminalChecks.runsForegroundProgram(pid), false);
  assert.equal(idle(), true, "the line has not been submitted");
  assert.equal(await expire(), true, "the widget still owns the shell");
  assert.ok(record.cleanupTimer);
  await writeFile(join(home, "release"), "");
  await until(() => existsSync(join(home, "finished")), "key binding returned");
  write("print -r -- RESUMED-$$\r");
  await until(() => record.backlog.includes("RESUMED-" + pid) && idle(), "same PID");
  const [dir] = await dirs();
  assert.deepEqual((await readdir(dir)).filter((name) => name.startsWith("check-")), []);
  assert.equal(await expire(), false, "the next genuine prompt is reclaimable");
});

test("ZLE waiting inside a user widget is not an idle top-level prompt", mac, async (t) => {
  const { home, open } = await fixture(t, [
    'function ask_widget { print -r -- $$ >| "$HOME/question"; read -k 1 choice }',
    'zle -N ask_widget',
    "bindkey '^Xz' ask_widget",
  ].join("\n"));
  process.env.TMPDIR = home; // A multibyte TMPDIR must also support the FIFO.
  const { pid, record, idle, write, expire } = open();
  await until(idle, "first prompt");
  write("\x18z");
  await until(() => existsSync(join(home, "question")), "nested read");
  assert.equal(await expire(), true);
  write("y");
  write("print -r -- ANSWER-$choice-$$\r");
  await until(() => record.backlog.includes("ANSWER-y-" + pid) && idle(), "widget consumed the right key");
  assert.equal(await expire(), false);
});

test("a broken ZLE probe defers cleanup and never writes to a replacement file", mac, async (t) => {
  const { open, dirs } = await fixture(t);
  const { idle, expire, close } = open();
  await until(idle, "first prompt");
  const [dir] = await dirs();
  const fifo = join(dir, "probe");
  await rm(fifo);
  assert.equal(await expire(), true);
  await writeFile(fifo, "unchanged");
  assert.equal(await expire(), true);
  assert.equal(await readFile(fifo, "utf8"), "unchanged");
  close();
  assert.deepEqual(await dirs(), []);
});

test("an unset ZDOTDIR stays unset and a background helper does not prevent idle cleanup", mac, async (t) => {
  const { home, open, dirs } = await fixture(t);
  delete process.env.ZDOTDIR;
  await writeFile(join(home, ".zshenv"), '[[ -z ${ZDOTDIR+x} ]] && print -r -- restored > "$HOME/unset"\n');
  const { record, pid, idle, write, expire } = open();
  await until(idle, "first prompt");
  assert.equal(await readFile(join(home, "unset"), "utf8"), "restored\n");
  write("/bin/sleep 2 & print -r -- HELPER-${!}-$$\r");
  const marker = new RegExp("HELPER-(\\d+)-" + pid);
  await until(() => marker.test(record.backlog) && idle(), "prompt with live helper");
  const helper = Number(marker.exec(record.backlog)[1]);
  process.kill(helper, 0);
  assert.equal(await expire(), false);
  await until(() => record.exited, "shell exited");
  assert.deepEqual(await dirs(), []);
});

test("unavailable zsh hooks defer expiry silently and explicit close releases the observer", mac, async (t) => {
  const { open, dirs } = await fixture(t, "fpath=()");
  const { record, expire, close } = open();
  await until(() => record.backlog.includes("Ready-"), "unmodified prompt");
  assert.doesNotMatch(record.backlog, /__ccw_|add-zle-hook-widget/);
  assert.equal(await expire(), true);
  close();
  await until(() => record.exited, "closed");
  assert.deepEqual(await dirs(), []);
});

test("macOS zsh removes private bootstrap after PTY startup failure", mac, async (t) => {
  const { open, dirs } = await fixture(t);
  const pty = createRequire(import.meta.url)("node-pty");
  t.mock.method(pty, "spawn", () => { throw new Error("fixture spawn failure"); });
  assert.throws(open, /fixture spawn failure/);
  assert.deepEqual(await dirs(), []);
});
