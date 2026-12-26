# Architecture

## Standalone boundary

Claude Code Web is a single standalone Next.js application. Its runtime dependencies contain no `@earendil-works/*`, Pi Agent RPC, Pi session reader, Pi authentication/provider stack or Pi packaging scripts. The only model runtime is `@anthropic-ai/claude-agent-sdk`, which invokes the locally installed Claude Code CLI.

```
Browser
  -> app/page.tsx (root wrapper) / app/claude/page.tsx
     -> Claude presentation: messages, tool cards, tasks, approvals, checkpoints
     -> shared local workspace: files, git, terminal, minimap, attachments
  -> app/api/claude/*       Claude Code runtime control
  -> filesystem/Git/PTY APIs explicitly retained for the workspace panels
```

## Claude runtime

| Route                    | Responsibility                                                                                    |
| ------------------------ | ------------------------------------------------------------------------------------------------- |
| `/api/claude`            | List Claude sessions, run/resume SDK query, stream text/tool/usage events, create background jobs |
| `/api/claude/watch`      | Watch native Claude Code JSONL files and task snapshots                                           |
| `/api/claude/approval`   | Single-use local approval decisions                                                               |
| `/api/claude/session`    | Native rename/fork/delete and Markdown/JSON export                                                |
| `/api/claude/checkpoint` | Dry-run preview, file fingerprint validation and native rewind                                    |
| `/api/claude/commands`   | Discover SDK commands/skills with hooks disabled                                                  |
| `/api/claude/tasks`      | Stop/dismiss/query in-memory background tasks                                                     |

Authentication settings stay in `~/.claude/settings.json`; `lib/claude-env.mjs` clears stale Anthropic override variables from the parent process before starting CLI, allowing the CLI to load user configuration. Credentials are never serialized to browser responses.

## Session search and organization

`lib/claude-search.ts` reads native transcripts through the Claude SDK, extracts bounded search units from user, assistant, tool-call and tool-result content, filters synthetic reminders/notifications, and scores case-insensitive multi-term matches across content and metadata. Snippets are length-bounded and redact common credential patterns. UI pin/archive state is stored separately from native transcripts so Claude Code remains the source of truth for conversation data.

## Settings safety

`lib/claude-settings.ts` reads `~/.claude/settings.json`, recursively masks credential-like keys, and returns only the redacted view plus field paths and an optimistic revision hash. Saves merge unchanged mask placeholders back to existing values server-side, validate structure/depth/size, serialize writes, and atomically replace the file with restrictive permissions. Credentials never cross the API boundary; CLI-managed interpretation and reload timing are shown in the UI.

## Event normalization

`app/api/claude/messages.ts` converts native Claude assistant/user/tool records into display messages. It correlates:

- tool calls and results by `tool_use_id`;
- nested subagent tool cards by `parent_tool_use_id`;
- background status by `task_id`, `tool_use_id`, `run_id` and usage snapshots;
- persisted `<task-notification>` XML as status only, never as user-visible chat.

`app/claude/progress.ts` derives task progress only from successful tool results. It handles TodoWrite replacement, TaskCreate/Update/List/Get, failed updates, deletion and task-list ID reuse.

## Workspace APIs and access control

Retained generic routes are limited to `cwd`, `file-index`, `files`, `git`, `html-preview` and `terminal`. File operations require paths inside roots explicitly validated during the current server lifetime. The server binds only 127.0.0.1. HTML previews remain sandboxed with per-grant tokens. Terminal uses `node-pty`; xterm handles rendering in the browser.

No Pi session scanner is consulted to derive allowed roots. Selecting/validating a project through the UI is the only way to add that root for the current server process. Root validation and file mutation maintain their symlink/traversal protections and per-file serialization without SDK-specific helpers.

## UI retention

The Claude page and existing pi-web CSS/layout primitives are preserved: sidebar, resizable panels, minimap, responsive mobile behavior, Markdown/KaTeX/Mermaid/prism rendering, file explorer/viewer, Git diff, terminal, attachments, model selector, and slash menu styling. `components/MessageView.tsx` is now a small Claude-facing view plus retained diff renderer; Pi extension cards, web-card bridge, composer hooks and Pi RPC UI were removed.

The original project attribution and MIT license remain in LICENSE and NOTICE.md. Original pi-web can continue running independently on 30141.

## Standalone boundaries

The server listens on loopback. The Next proxy checks Host and API request origin before dispatch. CLI clients without browser metadata can still access local endpoints. This assumes a trusted single-user machine. Sandboxed HTML preview resources use their own token checks. The Claude-specific routes additionally require the workspace request header.

The frozen upstream demo is retained for reference only and excluded from the application typecheck and lint. The local CI definition runs checks and builds without publishing. Historical Pi desktop packaging, site and release workflows remain in the original Git history.
