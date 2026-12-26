export function allowed(req: Request) {
  const host = req.headers.get("host") ?? "";
  return (
    /^(127\.0\.0\.1|localhost):\d+$/.test(host) &&
    req.headers.get("x-claude-web") === "1" &&
    (!req.headers.has("origin") || req.headers.get("origin") === "http://" + host)
  );
}
