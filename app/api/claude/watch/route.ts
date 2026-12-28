import { cliBusy } from "../cli-busy";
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
  let cleanup: () => void;
  const stream = new ReadableStream({
    start(controller) {
      const encoder = new TextEncoder();
      let closed = false;
      const send = (event: object) => {
        if (!closed) controller.enqueue(encoder.encode(JSON.stringify(event) + "\n"));
      };
      const unsubscribe = subscribe((changed) =>
        send(changed ? { list: true, history: !!id && changed.has(id) } : { ready: true }),
      );
      const encode = taskEncoder();
      const delta = new URL(request.url).searchParams.get("delta") === "1";
      const detachTasks = subscribeTasks(id, (update) => send(delta ? encode(update) : update));
      let last: boolean | undefined;
      let poll: ReturnType<typeof setTimeout> | undefined;
      const check = async () => {
        if (!id || closed) return;
        const running = await cliBusy(id);
        if (closed) return;
        if (last !== running) send({ cliBusy: running });
        last = running;
        poll = setTimeout(check, 1500);
      };
      void check();
      const heartbeat = setInterval(() => send({ ping: true }), 12000);
      const close = () => {
        if (closed) return;
        cleanup();
        controller.close();
      };
      cleanup = () => {
        if (closed) return;
        closed = true;
        clearTimeout(poll);
        clearInterval(heartbeat);
        unsubscribe();
        detachTasks();
        request.signal.removeEventListener("abort", close);
      };
      if (request.signal.aborted) return close();
      request.signal.addEventListener("abort", close, { once: true });
    },
    cancel() {
      cleanup();
    },
  });
  return new Response(stream, {
    headers: {
      "Content-Type": "application/x-ndjson",
      "Cache-Control": "no-store, no-transform",
      "X-Accel-Buffering": "no",
    },
  });
}
