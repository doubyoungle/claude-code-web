import { allowed } from "../access";
import {
  claudeUiStateActions,
  getClaudeUiState,
  updateClaudeUiState,
  type ClaudeUiStateAction,
} from "@/lib/claude-ui-state";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

const noStore = { "Cache-Control": "no-store" };

export async function GET(request: Request) {
  if (!allowed(request)) return Response.json({ error: "仅限本机工作区" }, { status: 403 });
  try {
    return Response.json(await getClaudeUiState(), { headers: noStore });
  } catch {
    return Response.json({ error: "无法读取会话界面状态" }, { status: 500 });
  }
}

export async function POST(request: Request) {
  if (!allowed(request)) return Response.json({ error: "仅限本机工作区" }, { status: 403 });
  const body = await request.json().catch(() => null);
  const action = body?.action;
  const id = body?.id;
  if (
    typeof action !== "string" ||
    !claudeUiStateActions.includes(action as ClaudeUiStateAction) ||
    typeof id !== "string"
  )
    return Response.json({ error: "无效的界面状态操作" }, { status: 400 });
  try {
    return Response.json(await updateClaudeUiState(action as ClaudeUiStateAction, id), { headers: noStore });
  } catch (error) {
    if (error instanceof Error && error.message === "无效的界面状态参数")
      return Response.json({ error: error.message }, { status: 400 });
    return Response.json({ error: "无法保存会话界面状态" }, { status: 500 });
  }
}
