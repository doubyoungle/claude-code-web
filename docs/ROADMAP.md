# Roadmap

## Completed: standalone de-Pi refactor

- Removed Pi Agent dependencies and lock entries; no runtime import or service uses `@earendil-works/*`.
- Removed Pi routes for agent/RPC/sessions/subagents/models/auth/plugins/MCP/skills and Pi entry layout/proxy/PWA.
- Replaced Pi-specific MessageView, terminal environment, file mutation lock, slash types and allowed-root session scan with standalone implementations.
- Retained generic UI and workspace APIs only; root and /claude both render Claude Web on 30142.
- Original pi-web on 30141 is intentionally outside this repository's runtime.

## Completed in the latest phase

- Full-text search across native Claude user/assistant text, tool calls and results, titles and project paths; redacted snippets, result kinds, click-to-open scroll/highlight.
- Session pinning and archiving with local state at `~/.claude-web/ui-state.json`, active/archived views, menu actions and pinned-first ordering.
- Complete settings UI backed by `~/.claude/settings.json`: common form and full JSON modes, recursive secret masks, placeholder-preserving saves, rotation/deletion, revision conflict checks and atomic writes.
- Browser regression coverage added for search locate/highlight, pin/archive views, redacted form/JSON settings and masked saves.

## Local workspace and desktop

- Cached history rendering and per-connection stream patches. Cold reconnects recover a full snapshot.
- Per-session text membership filters with exact verification, bounded memory, and lazy refresh on transcript changes.
- User resources, MCP project grants, plugin and skill management, hook and permission controls, revisioned settings backups.
- Child transcript and task controls, checkpoint timeline with bounded diff previews.
- Local macOS menu bar app and installer. See [packaging](../packaging/macos/README.md).
