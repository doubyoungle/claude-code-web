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
  const { id, cwd, busy } = options;
  const hidden = usePageHiddenFor(HIDDEN_PAGE_GRACE_MS);
  const [connected, setConnected] = useState(false);
  const latest = useRef(options);
  const flush = useRef<(() => void) | null>(null);
  const syncRequest = useRef<AbortController | null>(null);

  useLayoutEffect(() => {
    latest.current = options;
  });
  useLayoutEffect(() => {
    if (!busy) flush.current?.();
    return () => {
      syncRequest.current?.abort();
    };
  }, [id, cwd, busy]);

  useEffect(() => {
    if (hidden) return;
    let disposed = false;
    let run: string | undefined;
    let ended = false;
    let retries = 0;
    let reconcile = true;
    let streaming = false;
    let dirty = false,
      changed = false;
    let active: AbortController | undefined;
    let reconnect: ReturnType<typeof setTimeout> | undefined;
    let stale: ReturnType<typeof setTimeout> | undefined;
    let retryRefresh: ReturnType<typeof setTimeout> | undefined;
    let refreshFailures = 0;
    let refreshing = false;
    let fallback: AbortController | undefined;
    let fallbackTimer: ReturnType<typeof setTimeout> | undefined;
    function deliver() {
      if (disposed || !dirty || refreshing || retryRefresh || latest.current.busy || latest.current.id !== id) return;
      const history = changed && !!id;
      dirty = changed = false;
      const request = new AbortController();
      syncRequest.current = request;
      refreshing = true;
      void Promise.allSettled([
        latest.current.onList(request.signal),
        history ? latest.current.onHistory(request.signal) : undefined,
      ]).then((results) => {
        refreshing = false;
        if (disposed) return;
        if (results.some((result) => result.status === "rejected") || request.signal.aborted) {
          dirty = true;
          changed ||= history;
          if (request.signal.aborted) return deliver();
          if (refreshFailures >= 3) return;
          const delay = 500 * 2 ** refreshFailures++;
          retryRefresh = setTimeout(() => {
            retryRefresh = undefined;
            deliver();
          }, delay);
          return;
        }
        refreshFailures = 0;
        deliver();
      });
    }
    flush.current = deliver;
    function applyTasks(update: TaskUpdate) {
      if (disposed || latest.current.id !== id) return;
      const task = update.tasks.find((candidate) => candidate.id === id);
      latest.current.onTasks(update);
      if ((run && run !== task?.runId) || (task?.ended && (!ended || run !== task.runId))) {
        dirty = changed = true;
        deliver();
      }
      run = task?.runId;
      ended = !!task?.ended;
    }
    async function pollTasks() {
      if (disposed) return;
      if (!streaming) {
        const controller = new AbortController();
        fallback = controller;
        const timeout = setTimeout(() => controller.abort(), 5000);
        try {
          const response = await fetch("/api/claude/tasks" + (id ? "?id=" + encodeURIComponent(id) : ""), {
            cache: "no-store",
            headers: { "x-claude-web": "1" },
            signal: controller.signal,
          });
          if (response.ok) {
            const update = await response.json() as TaskUpdate;
            if (!streaming && !controller.signal.aborted && Array.isArray(update.tasks)) applyTasks(update);
          }
        } catch {
          // The watch stream and task polling recover independently.
        } finally {
          clearTimeout(timeout);
        }
      }
      if (!disposed) fallbackTimer = setTimeout(pollTasks, 4000);
    }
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
            if (event.tasks && latest.current.id === id) applyTasks(decode(event));
            if (event.ready) {
              streaming = true;
              fallback?.abort();
              setConnected(true);
              retries = 0;
            }
            if (event.list || (event.ready && reconcile)) {
              refreshFailures = 0;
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
          streaming = false;
          latest.current.onCliBusy("");
          setConnected(false);
          reconcile = true;
          reconnect = setTimeout(connect, Math.min(1000 * 2 ** retries++, 15000));
        }
      }
    }
    void connect();
    fallbackTimer = setTimeout(pollTasks, 4000);
    return () => {
      disposed = true;
      flush.current = null;
      clearTimeout(reconnect);
      clearTimeout(stale);
      clearTimeout(retryRefresh);
      clearTimeout(fallbackTimer);
      fallback?.abort();
      active?.abort();
      syncRequest.current?.abort();
      setConnected(false);
    };
  }, [id, cwd, hidden]);
  return connected && !hidden;
}
