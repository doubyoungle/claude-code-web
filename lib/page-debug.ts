const PAGE_ID_KEY = Symbol.for("claude-web:page-id");

export function pageId(): string {
  const store = globalThis as Record<PropertyKey, unknown>;
  const existing = store[PAGE_ID_KEY];
  if (typeof existing === "string") return existing;
  const id = Date.now().toString(36) + "-" + Math.random().toString(36).slice(2, 10);
  store[PAGE_ID_KEY] = id;
  return id;
}

export function trackEventSource<T>(
  _kind: "file-watch" | "terminal",
  source: T,
  _label: string | null = null,
): T {
  void _kind;
  void _label;
  return source;
}
