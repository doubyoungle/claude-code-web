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

## Next possible product phases

1. Optional real-model acceptance in a local terminal (streaming, approvals, tasks, subagents, checkpoints).
2. MCP server management backed only by Claude Code SDK configuration, with clear permission boundaries.
3. Skills/plugin discovery and diagnostics using Claude Code native configuration.
4. Dedicated subagent transcript panel, including historical child text and per-task stop affordances when supported by SDK capabilities.
5. Checkpoint history indicators with clearly bounded rewind scope.
6. Packaging as a standalone desktop or local service distribution.
