import { cwdAccessRefusal } from "@/lib/file-access";
import { allowed } from "../access";
import { resource } from "@/lib/claude-resources";
import { ClaudeSettingsError } from "@/lib/claude-settings";
export const runtime = "nodejs";
export async function POST(req: Request) {
  if (!allowed(req)) return Response.json({ error: "仅限本机工作区" }, { status: 403 });
  try {
    const raw = await req.text();
    if (Buffer.byteLength(raw) > 3 * 1024 * 1024)
      return Response.json({ error: "请求过大" }, { status: 413 });
    const args = JSON.parse(raw);
    if (args.trusted === true && args.cwd) {
      const denied = await cwdAccessRefusal(args.cwd);
      if (denied) return denied;
    }
    return Response.json(await resource(args), { headers: { "Cache-Control": "no-store" } });
  } catch (e) {
    return Response.json(
      { error: e instanceof ClaudeSettingsError ? e.message : "操作失败，请检查资源和文件格式" },
      { status: e instanceof ClaudeSettingsError ? e.status : 400 },
    );
  }
}
