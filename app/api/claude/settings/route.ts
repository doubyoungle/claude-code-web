import { allowed } from "../access";
import {
  ClaudeSettingsError,
  getClaudeSettings,
  readSettingsRequestBody,
  saveClaudeSettings,
} from "@/lib/claude-settings";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

function errorResponse(error: unknown) {
  if (error instanceof ClaudeSettingsError)
    return Response.json(
      { error: error.message },
      { status: error.status, headers: { "Cache-Control": "no-store" } },
    );
  return Response.json(
    { error: "无法读取或保存 Claude Code 设置，请检查本机设置文件权限" },
    { status: 500, headers: { "Cache-Control": "no-store" } },
  );
}

export async function GET(request: Request) {
  if (!allowed(request)) return Response.json({ error: "仅限本机工作区" }, { status: 403 });
  try {
    return Response.json(await getClaudeSettings(), { headers: { "Cache-Control": "no-store" } });
  } catch (error) {
    return errorResponse(error);
  }
}

export async function POST(request: Request) {
  if (!allowed(request)) return Response.json({ error: "仅限本机工作区" }, { status: 403 });
  try {
    const { settings, expectedRevision } = await readSettingsRequestBody(request);
    return Response.json(await saveClaudeSettings(settings, expectedRevision), {
      headers: { "Cache-Control": "no-store" },
    });
  } catch (error) {
    return errorResponse(error);
  }
}
