import { allowed } from "../access";
import { registry } from "../permissions";

export const runtime = "nodejs";
export async function POST(req: Request) {
  if (!allowed(req)) return Response.json({ error: "仅限本机工作区" }, { status: 403 });
  const body = await req.json().catch(() => null);
  if (
    !body ||
    typeof body.requestId !== "string" ||
    typeof body.allow !== "boolean" ||
    (body.answers !== undefined &&
      (!body.answers ||
        typeof body.answers !== "object" ||
        Array.isArray(body.answers) ||
        Object.values(body.answers).some((v) => typeof v !== "string")))
  )
    return Response.json({ error: "无效的审批参数" }, { status: 400 });
  const decide = registry.pending.get(body.requestId);
  if (!decide) return Response.json({ error: "请求已过期或已处理" }, { status: 409 });
  if (!decide({ allow: body.allow, answers: body.answers }))
    return Response.json({ error: "请回答所有问题" }, { status: 400 });
  return Response.json({ ok: true });
}
