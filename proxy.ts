import { NextResponse, type NextRequest } from "next/server";
import { pageFramingHeaders } from "@/lib/frame-ancestors";
import { hasJsonContentType, isApiRequestAllowed, isHtmlPreviewRequest } from "@/lib/request-security";

// This app is loopback-only. Apply the boundary before dispatch, including
// shared workspace routes which have no Claude-specific request header.
export function proxy(request: NextRequest) {
  const path = request.nextUrl.pathname;
  const api = path === "/api" || path.startsWith("/api/");
  const host = request.headers.get("host") ?? "";
  if (!/^(?:127\.0\.0\.1|localhost)(?::\d{1,5})?$/i.test(host)) {
    return NextResponse.json({ error: "Untrusted host" }, { status: 403 });
  }

  if (api) {
    // Sandboxed preview resources have an opaque origin. The route checks
    // its token and sets its own sandbox CSP on every GET/HEAD response.
    if (isHtmlPreviewRequest(request)) return NextResponse.next();
    if (!isApiRequestAllowed(request)) {
      return NextResponse.json({ error: "Untrusted API request" }, { status: 403 });
    }
    if (request.method === "POST" &&
        (path.startsWith("/api/terminal") || path.startsWith("/api/cwd/")) &&
        !hasJsonContentType(request)) {
      return NextResponse.json({ error: "Expected application/json" }, { status: 415 });
    }
    return NextResponse.next();
  }

  const response = NextResponse.next();
  for (const [key, value] of pageFramingHeaders()) response.headers.set(key, value);
  return response;
}

export const config = { matcher: ["/", "/claude", "/api/:path*"] };
