"use client";
import { taskDecoder } from "./task-wire";
import type { TaskUpdate } from "./task-types";

import { useEffect, useLayoutEffect, useRef, useState } from "react";
import { HIDDEN_PAGE_GRACE_MS, usePageHiddenFor } from "@/hooks/usePageHidden";

type SyncOptions = {
  id: string;
  cwd: string;
  busy: boolean;
  onCliBusy: (id: string) => void;
  onTasks: (update: TaskUpdate) => void;
  onList: (signal: AbortSignal) => Promise<unknown>;
  onHistory: (signal: AbortSignal) => Promise<unknown> | undefined;
};

// Deliver live task snapshots immediately. Reconcile persisted history once the active turn ends.
export function useClaudeSync(options: SyncOptions): boolean {
  const { id, busy } = options;
  const hidden = usePageHiddenFor(HIDDEN_PAGE_GRACE_MS);
  const [connected, setConnected] = useState(false);
  const latest = useRef(options);
  const flush = useRef<(() => void) | null>(null);
  const syncRequest = useRef<AbortController | null>(null);
  const parked = useRef(false);

  useLayoutEffect(() => {
    latest.current = options;
  });
  useLayoutEffect(() => {
    if (!busy) flush.current?.();
    return () => {
      syncRequest.current?.abort();
    };
  }, [id, busy]);

  useEffect(() => {
    if (hidden) {
      parked.current = true;
      return;
    }
    let disposed = false;
    let run: string | undefined;
    let ended = false;
    let retries = 0;
    let reconcile = parked.current;
    parked.current = false;
    let dirty = false,
      changed = false;
    let active: AbortController | undefined;
    let reconnect: ReturnType<typeof setTimeout> | undefined;
    let stale: ReturnType<typeof setTimeout> | undefined;
    function deliver() {
      if (disposed || !dirty || latest.current.busy || latest.current.id !== id) return;
      syncRequest.current?.abort();
      const history = changed && !!id;
      dirty = changed = false;
      const request = new AbortController();
      syncRequest.current = request;
      const retry = () => {
        dirty = true;
        changed ||= history;
      };
      request.signal.addEventListener("abort", retry, { once: true });
      void Promise.allSettled([
        latest.current.onList(request.signal),
        history ? latest.current.onHistory(request.signal) : undefined,
      ]).then(() => request.signal.removeEventListener("abort", retry));
    }
    flush.current = deliver;
    async function connect() {
      const controller = new AbortController();
      active = controller;
      const arm = () => {
        clearTimeout(stale);
        stale = setTimeout(() => controller.abort(), 35000);
      };
      arm();
      try {
        const response = await fetch(
          "/api/claude/watch" + (id ? "?delta=1&id=" + encodeURIComponent(id) : ""),
          {
            cache: "no-store",
            headers: { "x-claude-web": "1" },
            signal: controller.signal,
          },
        );
        if (!response.ok || !response.body) throw Error("Watch unavailable");
        const decode = taskDecoder();
        const reader = response.body.pipeThrough(new TextDecoderStream()).getReader();
        let buffer = "";
        while (!disposed) {
          const { done, value } = await reader.read();
          if (done || disposed) break;
          arm();
          const lines = (buffer + value).split("\n");
          buffer = lines.pop() ?? "";
          for (const line of lines) {
            if (!line) continue;
            const event = JSON.parse(line);
            if (typeof event.cliBusy === "boolean" && latest.current.id === id)
              latest.current.onCliBusy(event.cliBusy ? id : "");
            if (event.tasks && latest.current.id === id) {
              const task = (event as TaskUpdate).tasks.find((t) => t.id === id);
              latest.current.onTasks(decode(event));
              if ((run && run !== task?.runId) || (task?.ended && (!ended || run !== task.runId))) {
                dirty = changed = true;
                deliver();
              }
              run = task?.runId;
              ended = !!task?.ended;
            }
            if (event.ready) {
              setConnected(true);
              retries = 0;
            }
            if (event.list || (event.ready && reconcile)) {
              dirty = true;
              changed ||= !!event.history || reconcile;
              reconcile = false;
              deliver();
            }
          }
        }
      } catch {
        // Retries reconcile changes written while offline or after a server restart.
      } finally {
        controller.abort();
        clearTimeout(stale);
        if (!disposed) {
          latest.current.onCliBusy("");
          setConnected(false);
          reconcile = true;
          reconnect = setTimeout(connect, Math.min(1000 * 2 ** retries++, 15000));
        }
      }
    }
    void connect();
    return () => {
      disposed = true;
      flush.current = null;
      clearTimeout(reconnect);
      clearTimeout(stale);
      active?.abort();
      syncRequest.current?.abort();
      setConnected(false);
    };
  }, [id, hidden]);
  return connected && !hidden;
}
