import { cwdAccessRefusal } from "@/lib/file-access";
import { allowed } from "../access";
import { claudeEnvironment } from "@/lib/claude-env.mjs";
import { isAbsolute } from "node:path";
import { realpath, stat } from "node:fs/promises";
import { commandCatalog } from "./catalog";

export const runtime = "nodejs";

const pending = new Map<string, ReturnType<typeof commandCatalog>>();

export async function POST(req: Request) {
  if (!allowed(req)) return Response.json({ error: "仅限本机工作区" }, { status: 403 });
  try {
    const body = await req.json().catch(() => null);
    if (!body || typeof body !== "object" || Array.isArray(body))
      return Response.json({ error: "命令请求无效" }, { status: 400 });
    const { cwd, trusted } = body;
    if (trusted !== true) return Response.json({ error: "请先信任项目" }, { status: 403 });
    if (typeof cwd !== "string" || !isAbsolute(cwd) || !(await stat(cwd).catch(() => null))?.isDirectory())
      return Response.json({ error: "无效的项目路径" }, { status: 400 });
    const path = await realpath(cwd);
    const denied = await cwdAccessRefusal(path);
    if (denied) return denied;
    let result = pending.get(path);
    if (!result) {
      result = commandCatalog(path, claudeEnvironment()).finally(() => pending.delete(path));
      pending.set(path, result);
    }
    return Response.json({ commands: await result }, { headers: { "Cache-Control": "no-store" } });
  } catch {
    return Response.json({ error: "Claude Code 命令加载失败" }, { status: 500 });
  }
}
