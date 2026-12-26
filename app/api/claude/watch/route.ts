import { subscribeTasks } from "../tasks/store";
import { homedir } from "node:os";
import { join } from "node:path";
import { allowed } from "../access";
import { observeSessions, sessionIdPattern } from "./observer";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";
const subscribe = observeSessions(join(homedir(), ".claude", "projects"));

export function GET(request: Request) {
  if (!allowed(request)) return Response.json({ error: "仅限本机工作区" }, { status: 403 });
  const id = new URL(request.url).searchParams.get("id");
  if (id && !sessionIdPattern.test(id)) return Response.json({ error: "会话 ID 无效" }, { status: 400 });
  let close: () => void;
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
      const detachTasks = subscribeTasks(id, send);
      const heartbeat = setInterval(() => send({ ping: true }), 12000);
      close = () => {
        if (closed) return;
        closed = true;
        clearInterval(heartbeat);
        unsubscribe();
        detachTasks();
        request.signal.removeEventListener("abort", close);
        if (controller.desiredSize !== null) controller.close();
      };
      if (request.signal.aborted) return close();
      request.signal.addEventListener("abort", close, { once: true });
    },
    cancel() {
      close();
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
