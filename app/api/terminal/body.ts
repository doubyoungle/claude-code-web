import { readBodyWithinLimit, RequestBodyTooLargeError } from "@/lib/bounded-form-data";

// An input can contain 64 Ki UTF-16 units, each escaped as six JSON bytes.
export async function terminalBody(req: Request): Promise<Record<string, unknown> | Response> {
  try {
    const bytes = await readBodyWithinLimit(req, 6 * 64 * 1024 + 1024);
    const body = JSON.parse(new TextDecoder().decode(bytes));
    if (body && typeof body === "object" && !Array.isArray(body)) return body;
  } catch (error) {
    if (error instanceof RequestBodyTooLargeError)
      return Response.json({ error: "Request too large" }, { status: 413 });
  }
  return Response.json({ error: "Invalid JSON object" }, { status: 400 });
}
