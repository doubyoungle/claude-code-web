import { allowed } from "../access";
import { searchClaudeSessions } from "@/lib/claude-search";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

export async function GET(request: Request) {
  if (!allowed(request)) return Response.json({ error: "仅限本机工作区" }, { status: 403 });
  const params = new URL(request.url).searchParams;
  const query = params.get("q") ?? "";
  const archivedValue = params.get("archived") ?? "0";
  if (archivedValue !== "0" && archivedValue !== "1")
    return Response.json({ error: "无效的归档筛选" }, { status: 400 });
  if (!query.trim() || query.length > 200)
    return Response.json({ error: "请输入 1 至 200 个字符的搜索内容" }, { status: 400 });
  try {
    const result = await searchClaudeSessions(query, archivedValue === "1",request.signal);
    if (!result) return Response.json({ error: "搜索内容过长或关键词过多" }, { status: 400 });
    return Response.json(result, { headers: { "Cache-Control": "no-store" } });
  } catch {
    return Response.json({ error: "无法搜索本机会话，请检查 Claude Code 会话目录" }, { status: 500 });
  }
}
