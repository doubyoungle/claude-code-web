import { allowed } from "../access";
import { cancelSubmission, currentJob, dismiss, stopJob, submissionStatus, taskList } from "./store";
import { sessionIdPattern } from "../watch/observer";
export const runtime = "nodejs";
export function GET(req: Request) {
  if (!allowed(req)) return Response.json({ error: "仅限本机工作区" }, { status: 403 });
  const id = new URL(req.url).searchParams.get("id");
  if (id && !sessionIdPattern.test(id)) return Response.json({ error: "会话 ID 无效" }, { status: 400 });
  return Response.json({ tasks: taskList(), live: id ? currentJob(id)?.live : undefined }, {
    headers: { "Cache-Control": "no-store" },
  });
}
export async function POST(req: Request) {
  if (!allowed(req)) return Response.json({ error: "仅限本机工作区" }, { status: 403 });
  const body = await req.json().catch(() => null);
  if (
    body?.action === "cancel" &&
    typeof body.requestId === "string" &&
    /^[0-9a-f-]{36}$/i.test(body.requestId) &&
    cancelSubmission(body.requestId)
  )
    return Response.json({ accepted: true });
  if (body?.action === "status") {
    if (typeof body.requestId !== "string" || !/^[0-9a-f-]{36}$/i.test(body.requestId)) {
      return Response.json({ error: "提交编号无效" }, { status: 400 });
    }
    return Response.json(submissionStatus(body.requestId), { headers: { "Cache-Control": "no-store" } });
  }
  if (body?.action === "dismiss" && typeof body.id === "string") dismiss(body.id);
  else if (body?.action !== "stop" || !stopJob(body.id, body.runId))
    return Response.json({ error: "该任务已结束或已更换" }, { status: 409 });
  return Response.json({ tasks: taskList() });
}
