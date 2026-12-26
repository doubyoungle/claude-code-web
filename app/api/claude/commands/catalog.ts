import { query } from "@anthropic-ai/claude-agent-sdk";
import { execFileSync } from "node:child_process";

// An empty input stream only performs the SDK handshake. No user prompt,
// model turn, persisted session, hooks or MCP servers are needed for discovery.
export async function commandCatalog(cwd: string, env: NodeJS.ProcessEnv) {
  const executable = execFileSync("which", ["claude"], { encoding: "utf8", timeout: 3000 }).trim();
  const abortController = new AbortController();
  const timer = setTimeout(() => abortController.abort(), 10000);
  let run: ReturnType<typeof query> | undefined;
  try {
    run = query({
      prompt: (async function* () {})(),
      options: {
        cwd,
        env: { ...env, CLAUDE_CODE_DISABLE_NONESSENTIAL_TRAFFIC: "1" },
        abortController,
        pathToClaudeCodeExecutable: executable,
        tools: [],
        settingSources: ["user", "project", "local"],
        strictMcpConfig: true,
        settings: { disableAllHooks: true },
        settingsDelivery: "initialize",
        permissionMode: "dontAsk",
        persistSession: false,
      },
    });
    const commands = await run.supportedCommands();
    return commands
      .filter(({ name }) => name && !name.startsWith("__") && !/[\s/]/.test(name))
      .map(({ name, description, argumentHint, builtin }) => ({
        name,
        description: [argumentHint, description].filter(Boolean).join(" · ").slice(0, 500),
        source: builtin ? "prompt" : "skill",
      }));
  } finally {
    clearTimeout(timer);
    run?.close();
  }
}
