import { allowed } from "../access";
import { dismiss, stopJob, taskList } from "./store";
export const runtime = "nodejs";
export async function POST(req: Request) {
  if (!allowed(req)) return Response.json({ error: "仅限本机工作区" }, { status: 403 });
  const body = await req.json().catch(() => null);
  if (body?.action === "dismiss" && typeof body.id === "string") dismiss(body.id);
  else if (body?.action !== "stop" || !stopJob(body.id, body.runId))
    return Response.json({ error: "该任务已结束或已更换" }, { status: 409 });
  return Response.json({ tasks: taskList() });
}
