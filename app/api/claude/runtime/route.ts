import { allowed } from "../access";
import { runtimeInfo } from "./info";
import { cwdAccessRefusal } from "@/lib/file-access";
import { projectPath } from "@/lib/claude-layers";
export const runtime = "nodejs";
export async function GET(req: Request) {
  if (!allowed(req)) return Response.json({ error: "仅限本机工作区" }, { status: 403 });
  const params = new URL(req.url).searchParams;
  const cwd = params.get("trusted") === "1" ? params.get("cwd") : null;
  try {
    if (params.get("trusted") === "1") {
      const denied = await cwdAccessRefusal(cwd);
      if (denied) return denied;
    }
    return Response.json(await runtimeInfo(cwd ? await projectPath(cwd, true) : undefined), {
      headers: { "Cache-Control": "no-store" },
    });
  } catch {
    return Response.json({ error: "无法解析 Claude 运行配置，请检查设置文件和 CLI 路径" }, { status: 400 });
  }
}
