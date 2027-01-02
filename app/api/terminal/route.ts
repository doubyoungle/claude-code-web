import { terminalBody } from "@/app/api/terminal/body";
import { stat } from "fs/promises";
import { resolve } from "path";
import { NextResponse } from "next/server";
import { getAllowedFileRoots, isExistingFilePathAllowed } from "@/lib/file-access";
import { cwdMissingBody } from "@/lib/missing-cwd";
import { createTerminal } from "@/lib/terminal-manager";
import { windowsTerminalCwd } from "@/lib/terminal-cwd";
import { hasParentDirectorySegment, hasWindowsStreamSegment } from "@/lib/path-security";
import { errorMessage, httpErrorStatus } from "@/lib/errors";

export const dynamic = "force-dynamic";
export const runtime = "nodejs";

export async function POST(req: Request) {
  try {
    const body = await terminalBody(req);
    if (body instanceof Response) return body;
    if (body.id !== undefined && (typeof body.id !== "string" || !/^[a-f0-9]{32}$/.test(body.id))) {
      return NextResponse.json({ error: "Invalid terminal id" }, { status: 400 });
    }
    if (typeof body.cwd !== "string" || !body.cwd.trim()) {
      return NextResponse.json({ error: "cwd required" }, { status: 400 });
    }
    if (hasParentDirectorySegment(body.cwd) || hasWindowsStreamSegment(body.cwd)) {
      return NextResponse.json({ error: "Access denied" }, { status: 403 });
    }
    const cwd = resolve(body.cwd);
    const terminalCwd = windowsTerminalCwd(cwd) ?? cwd;
    let cwdStat;
    try {
      cwdStat = await stat(terminalCwd);
    } catch (error) {
      // A project folder deleted or moved outside claude-web: the typed refusal the
      // other routes give, not a 500 with the OS error text (#1422).
      const code = (error as NodeJS.ErrnoException).code;
      if (code === "ENOENT" || code === "ENOTDIR")
        return NextResponse.json(cwdMissingBody(cwd), { status: 400 });
      throw error;
    }
    if (!cwdStat.isDirectory()) {
      return NextResponse.json({ error: "cwd must be a directory" }, { status: 400 });
    }
    const roots = await getAllowedFileRoots();
    const terminalRoots = process.platform === "win32"
      ? new Set(Array.from(roots, (root) => windowsTerminalCwd(root)).filter((root): root is string => !!root))
      : roots;
    if (!isExistingFilePathAllowed(terminalCwd, terminalRoots)) {
      return NextResponse.json({ error: "Access denied" }, { status: 403 });
    }
    const id = createTerminal(
      terminalCwd,
      typeof body.cols === "number" ? body.cols : 80,
      typeof body.rows === "number" ? body.rows : 24,
      body.id as string | undefined,
    );
    return NextResponse.json({ id });
  } catch (error) {
    return NextResponse.json({ error: errorMessage(error) }, { status: httpErrorStatus(error) });
  }
}
