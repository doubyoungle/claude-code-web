# Claude Code Web — Development Notes

Standalone Next.js 16 app rooted at this repository. Default local address: `http://127.0.0.1:30142`. Do not introduce Pi Agent packages, services or APIs. The original pi-web may run separately on 30141; this project must not bind or depend on it.

```bash
npm run dev          # 127.0.0.1:30142
npm run typecheck
npm run lint
npm test
npm run build
```

- Use `~/.claude/settings.json` through `lib/claude-env.mjs`; never send credentials or raw settings to the browser.
- Claude Code owns sessions, authentication, tools, permissions, checkpoints, agents and tasks. Keep generic UI adapters separate from Claude runtime semantics.
- Only bind loopback by default. Generic file APIs authorize explicitly validated project roots; do not expose arbitrary filesystem access or remote binding.
- Run only one Next dev server for this repository because dev lock and `.next` output are shared. Keep browser checks against port 30142. Do not run production build while a dev server is active.
- Tests that call a real model may cost money and create temporary sessions. Prefer isolated fixture tests in `app/api/claude/*.test.mjs`, `app/claude/*.test.mjs` and `scripts/claude-permissions.test.mjs`.

<!-- BEGIN:nextjs-agent-rules -->

## This is NOT the Next.js you know

This version has breaking changes — APIs, conventions, and file structure may all differ from your training data. Read the relevant guide in `node_modules/next/dist/docs/` (resolved from this file's directory; in monorepos the `next` package may not be visible from the repo root) before writing any code. Heed deprecation notices.

This block is written and re-added by `next dev` — verify at `node_modules/next/dist/server/lib/generate-agent-files.js`. Removing it from a diff only re-creates the uncommitted change; committing it with your work keeps the tree clean.

<!-- END:nextjs-agent-rules -->

<!-- BEGIN:nextjs-agent-upgrade -->

## Next.js upgrade reminders

Upgrade reminders emitted by this project's installed Next.js CLI during `next dev` or `next build` are part of the `experimental.agentUpgrade` workflow. Follow these reminders' instructions while respecting user instructions declining upgrades.

<!-- END:nextjs-agent-upgrade -->
