import { terminalBody } from "@/app/api/terminal/body";
import { NextResponse } from "next/server";
import { getTerminalCwd, killTerminal, resizeTerminal, terminalCwdMatches, writeTerminal } from "@/lib/terminal-manager";
import { errorMessage } from "@/lib/errors";

export const dynamic = "force-dynamic";
export const runtime = "nodejs";

export async function GET(req: Request, { params }: { params: Promise<{ id: string }> }) {
  const { id } = await params;
  const cwd = getTerminalCwd(id);
  const expected = new URL(req.url).searchParams.get("cwd");
  if (cwd && expected && !terminalCwdMatches(id, expected)) {
    return NextResponse.json({ error: "Terminal belongs to a different workspace" }, { status: 409 });
  }
  return cwd
    ? NextResponse.json({ id, cwd })
    : NextResponse.json({ error: "Terminal expired or closed" }, { status: 404 });
}

export async function POST(req: Request, { params }: { params: Promise<{ id: string }> }) {
  try {
    const { id } = await params;
    const body = await terminalBody(req);
    if (body instanceof Response) return body;
    if (body.type === "input" && typeof body.data === "string" && body.data.length <= 64 * 1024) {
      return writeTerminal(id, body.data)
        ? NextResponse.json({ success: true })
        : NextResponse.json({ error: "Terminal not found" }, { status: 404 });
    }
    if (
      body.type === "resize" &&
      Number.isInteger(body.cols) &&
      Number.isInteger(body.rows) &&
      (body.cols as number) >= 2 &&
      (body.cols as number) <= 1000 &&
      (body.rows as number) >= 1 &&
      (body.rows as number) <= 1000
    ) {
      return resizeTerminal(id, body.cols as number, Math.max(2, body.rows as number))
        ? NextResponse.json({ success: true })
        : NextResponse.json({ error: "Terminal not found" }, { status: 404 });
    }
    return NextResponse.json({ error: "Invalid terminal command" }, { status: 400 });
  } catch (error) {
    return NextResponse.json({ error: errorMessage(error) }, { status: 500 });
  }
}

export async function DELETE(req: Request, { params }: { params: Promise<{ id: string }> }) {
  const { id } = await params;
  const expected = new URL(req.url).searchParams.get("cwd");
  if (!expected || terminalCwdMatches(id, expected)) killTerminal(id);
  return NextResponse.json({ success: true });
}
