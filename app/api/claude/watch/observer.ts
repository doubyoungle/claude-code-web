import { watch, type FSWatcher } from "node:fs";
import { readdir, stat } from "node:fs/promises";
import { basename, join } from "node:path";

export const sessionIdPattern = /^[a-f0-9]{8}-(?:[a-f0-9]{4}-){3}[a-f0-9]{12}$/i;
type Listener = (ids: ReadonlySet<string> | null) => void;

// One set of shallow watchers per server, irrespective of tab count. Never watch
// arbitrary paths supplied by clients or descend into subagents / tool outputs.
export function observeSessions(root: string, pollMs = 6000) {
  const listeners = new Set<Listener>();
  const watchers = new Map<string, FSWatcher>();
  let previous: Map<string, string> | undefined;
  let timer: ReturnType<typeof setTimeout> | undefined;
  let polling = false;
  let scanning = false;
  let queued = false;
  let resumeWatch = 0;

  function deliver(listener: Listener, ids: ReadonlySet<string> | null) {
    try {
      listener(ids);
    } catch {
      // A disconnected client cannot interrupt the other subscribers.
    }
  }

  function schedule(delay = 350) {
    if (listeners.size === 0) return;
    if (scanning) {
      queued = true;
      return;
    }
    if (timer && !polling && delay !== 0) return;
    polling = false;
    clearTimeout(timer);
    timer = setTimeout(scan, delay);
  }

  function attach(path: string) {
    if (watchers.has(path) || !listeners.size || Date.now() < resumeWatch) return;
    try {
      // macOS also reports appends as rename. Both event kinds trigger a
      // comparison. If the OS watcher fails, polling still reconciles changes.
      const watcher = watch(path, { persistent: false }, () => schedule());
      watchers.set(path, watcher);
      watcher.on("error", () => {
        resumeWatch = Date.now() + 30000;
        watcher.close();
        if (watchers.get(path) === watcher) watchers.delete(path);
      });
    } catch {
      // Missing directory, unsupported filesystem, or exhausted watch quota.
      resumeWatch = Date.now() + 30000;
    }
  }

  async function scan() {
    timer = undefined;
    scanning = true;
    try {
      attach(root);
      const dirs = new Set([root]);
      const files: string[] = [];
      for (const entry of await readdir(root, { withFileTypes: true })) {
        if (!listeners.size) return;
        if (!entry.isDirectory()) continue;
        const dir = join(root, entry.name);
        dirs.add(dir);
        attach(dir);
        const children = await readdir(dir, { withFileTypes: true }).catch(() => []);
        for (const child of children) {
          if (
            child.isFile() &&
            child.name.endsWith(".jsonl") &&
            sessionIdPattern.test(child.name.slice(0, -6))
          )
            files.push(join(dir, child.name));
        }
      }
      for (const [path, watcher] of watchers) {
        if (!dirs.has(path)) {
          watcher.close();
          watchers.delete(path);
        }
      }
      const next = new Map<string, string>();
      for (let i = 0; i < files.length; i += 32) {
        if (!listeners.size) return;
        await Promise.all(
          files.slice(i, i + 32).map(async (path) => {
            const info = await stat(path).catch(() => null);
            if (info) next.set(path, info.ino + ":" + info.size + ":" + info.mtimeMs);
          }),
        );
      }
      if (previous) {
        const changed = new Set<string>();
        for (const [path, version] of next)
          if (previous.get(path) !== version) changed.add(basename(path, ".jsonl"));
        for (const path of previous.keys()) if (!next.has(path)) changed.add(basename(path, ".jsonl"));
        if (changed.size) for (const listener of listeners) deliver(listener, changed);
      }
      if (listeners.size) {
        const ready = !previous;
        previous = next;
        if (ready) for (const listener of listeners) deliver(listener, null);
      }
    } catch {
      // The projects directory may not exist until the first CLI session.
      if (!previous && listeners.size) {
        previous = new Map();
        for (const listener of listeners) deliver(listener, null);
      }
    } finally {
      scanning = false;
      polling = !queued;
      const interval = Date.now() < resumeWatch || !watchers.size ? Math.min(1500, pollMs) : pollMs;
      if (listeners.size) timer = setTimeout(scan, queued ? 350 : interval);
      queued = false;
    }
  }

  return (listener: Listener) => {
    listeners.add(listener);
    if (listeners.size === 1) schedule(0);
    if (previous) deliver(listener, null);
    return () => {
      listeners.delete(listener);
      if (listeners.size) return;
      clearTimeout(timer);
      timer = undefined;
      previous = undefined;
      for (const watcher of watchers.values()) watcher.close();
      watchers.clear();
    };
  };
}
