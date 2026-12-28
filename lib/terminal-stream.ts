import { TERMINALS_PER_STREAM } from "./terminal-limits";
import { pageId, trackEventSource } from "./page-debug";
import type { TerminalEvent } from "./terminal-manager";

export interface TerminalStreamListener {
  /** The output offset to resume from; undefined for all of the history. */
  offset(): number | undefined;
  /** The stream reached the server after none was open for this terminal. */
  open(): void;
  event(event: TerminalEvent | { type: "missing" }): void;
  /** The stream dropped; it reopens by itself, or when the page is back or online. */
  down(exhausted?: boolean): void;
}

interface Entry {
  listener: TerminalStreamListener;
  attached: boolean;
}

type SourceLike = Pick<EventSource, "onopen" | "onmessage" | "onerror" | "close">;

const RETRY_MS = 2_000;

// Keep stable groups so a single disconnect or subscription change only reopens its own stream.
export function createTerminalStream(
  openSource: (url: string) => SourceLike = (url) =>
    trackEventSource("terminal", new EventSource(url), "terminals"),
  online: () => boolean = () => navigator.onLine,
) {
  let suspended = false;
  function group() {
    let failures = 0;
    const entries = new Map<string, Entry>();
    let source: SourceLike | null = null;
    let pending = false;
    let retry: ReturnType<typeof setTimeout> | null = null;

    const close = () => {
      if (retry) clearTimeout(retry);
      retry = null;
      if (!source) return;
      source.onopen = source.onmessage = source.onerror = null;
      source.close();
      source = null;
    };
    const drop = (exhausted = false) => {
      close();
      for (const entry of entries.values()) {
        entry.attached = false;
        entry.listener.down(exhausted);
      }
    };
    const open = () => {
      pending = false;
      close();
      if (suspended || !entries.size || !online()) return;
      const query = new URLSearchParams({ holder: pageId() });
      for (const [id, { listener }] of entries) {
        const offset = listener.offset();
        query.append("t", offset === undefined ? id : `${id}:${offset}`);
      }
      // The browser would reconnect with the offsets it was opened with: this reopens itself instead.
      const next = openSource(`/api/terminal/events?${query}`);
      const included = new Map(entries);
      source = next;
      next.onopen = () => {
        if (source !== next) return;
        for (const [id, entry] of entries) {
          if (entry.attached || included.get(id) !== entry) continue;
          entry.attached = true;
          entry.listener.open();
        }
      };
      next.onmessage = (message) => {
        if (source !== next) return;
        const event = JSON.parse(message.data) as (TerminalEvent | { type: "missing" }) & { id: string };
        const entry = entries.get(event.id);
        if (!entry || included.get(event.id) !== entry) return;
        failures = 0;
        entry.listener.event(event);
      };
      next.onerror = () => {
        if (source !== next) return;
        const exhausted = ++failures > 5;
        drop(exhausted);
        if (!exhausted) retry = setTimeout(open, RETRY_MS * 2 ** (failures - 1));
      };
    };
    // A burst of changes (a reload restoring every tab) reopens once.
    const reopen = () => {
      failures = 0;
      if (pending) return;
      pending = true;
      queueMicrotask(open);
    };

    return { entries, reopen, drop, close };
  }

  const groups = new Set<ReturnType<typeof group>>();
  const suspend = () => {
    suspended = true;
    for (const stream of groups) stream.drop();
  };
  const resume = () => {
    suspended = false;
    for (const stream of groups) stream.reopen();
  };
  if (typeof window !== "undefined") {
    window.addEventListener("pagehide", suspend);
    window.addEventListener("offline", suspend);
    window.addEventListener("pageshow", (event) => {
      if (event.persisted) resume();
    });
    window.addEventListener("online", resume);
  }

  return {
    subscribe(id: string, listener: TerminalStreamListener): () => void {
      const streams = [...groups];
      const stream =
        streams.find((s) => s.entries.has(id)) ??
        streams.find((s) => s.entries.size < TERMINALS_PER_STREAM) ??
        group();
      const entry = { listener, attached: false };
      groups.add(stream);
      stream.entries.set(id, entry);
      stream.reopen();
      return () => {
        if (stream.entries.get(id) !== entry) return;
        stream.entries.delete(id);
        if (stream.entries.size) stream.reopen();
        else {
          stream.close();
          groups.delete(stream);
        }
      };
    },
  };
}

export const terminalStream = createTerminalStream();
