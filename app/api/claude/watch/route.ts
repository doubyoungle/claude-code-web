import { cliBusy } from "../cli-busy";
import { desktopStreamSignal } from "@/lib/desktop-stream";
import { taskEncoder } from "@/app/claude/task-wire";
import { subscribeTasks } from "../tasks/store";
import { claudeDir } from "../../../../lib/claude-env.mjs";
import { join } from "node:path";
import { allowed } from "../access";
import { observeSessions, sessionIdPattern } from "./observer";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";
const subscribe = observeSessions(join(claudeDir(), "projects"));

export function GET(request: Request) {
  if (!allowed(request)) return Response.json({ error: "仅限本机工作区" }, { status: 403 });
  const id = new URL(request.url).searchParams.get("id");
  if (id && !sessionIdPattern.test(id)) return Response.json({ error: "会话 ID 无效" }, { status: 400 });
  const signal = desktopStreamSignal(request.signal);
  let cleanup: () => void;
  const stream = new ReadableStream({
    start(controller) {
      const encoder = new TextEncoder();
      let closed = false;
      let unsubscribe = () => {};
      let detachTasks = () => {};
      let poll: ReturnType<typeof setTimeout> | undefined;
      const close = () => {
        if (closed) return;
        cleanup();
        try { controller.close(); } catch { /* Reader already closed. */ }
      };
      cleanup = () => {
        if (closed) return;
        closed = true;
        clearTimeout(poll);
        clearInterval(heartbeat);
        unsubscribe();
        detachTasks();
        signal.removeEventListener("abort", close);
      };
      const send = (event: object) => {
        if (closed) return;
        try {
          const chunk = encoder.encode(JSON.stringify(event) + "\n");
          if (chunk.byteLength > (controller.desiredSize ?? 0)) {
            // A lost patch invalidates later deltas. Reconnect for a whole snapshot.
            close();
            return;
          }
          controller.enqueue(chunk);
        } catch {
          close();
        }
      };
      const heartbeat = setInterval(() => send({ ping: true }), 12000);
      unsubscribe = subscribe((changed) =>
        send(changed ? { list: true, history: !!id && changed.has(id) } : { ready: true }),
      );
      if (closed) return unsubscribe();
      const encode = taskEncoder();
      const delta = new URL(request.url).searchParams.get("delta") === "1";
      detachTasks = subscribeTasks(id, (update) => send(delta ? encode(update) : update));
      if (closed) return detachTasks();
      let last: boolean | undefined;
      const check = async () => {
        if (!id || closed) return;
        const running = await cliBusy(id);
        if (closed) return;
        if (last !== running) send({ cliBusy: running });
        last = running;
        poll = setTimeout(check, 1500);
      };
      void check();
      if (signal.aborted) return close();
      signal.addEventListener("abort", close, { once: true });
    },
    cancel() {
      cleanup();
    },
  }, { highWaterMark: 4 * 1024 * 1024, size: (chunk: Uint8Array) => chunk.byteLength });
  return new Response(stream, {
    headers: {
      "Content-Type": "application/x-ndjson",
      "Cache-Control": "no-store, no-transform",
      "X-Accel-Buffering": "no",
    },
  });
}
