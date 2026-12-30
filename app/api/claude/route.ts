import { cliBusy } from "./cli-busy";
import { turnOutput } from "./commands/output";
import { replyText } from "./reply-text";
import { cwdAccessRefusal } from "@/lib/file-access";
import { commandCatalog } from "./commands/catalog";
import { canSendDirectCliCommand } from "@/lib/composer-slash-commands";
import { normalizeCommandAlias } from "@/app/claude/command-alias.mjs";
import { commandHistory } from "@/lib/claude-history";
import { ambiguousSessionMessage, resolveClaudeSession } from "@/lib/claude-session-location";
import { sessionTitle, commandEvents } from "@/lib/claude-command.mjs";
import { validMode, resolveTools } from "@/app/claude/permission-mode";
import { runtimeHome } from "@/lib/runtime-home";
import { approvedServers } from "@/lib/claude-resources";
import { randomUUID } from "node:crypto";
import { prepareSubmission, releaseSubmission, startJob, completeJob, currentJob, publish, taskList } from "./tasks/store";
import { attachmentPrompt, validateAttachments } from "./attachments";
import type { TaskEvent } from "@/app/claude/task-types";
import { appendDelta } from "@/app/claude/command-format.mjs";
import type { TurnEnd } from "@/app/claude/types";
import { assistantFailure, turnEndReason, turnNotice } from "@/app/claude/turn-end.mjs";
import { isEffort, isModel, messageUsage, modelSettings } from "./options";
import { allowed } from "./access";
import { registry, createPermissions } from "./permissions";
import { Transcript } from "./messages";
import { claudeEnvironment, claudeExecutable as cli } from "@/lib/claude-env.mjs";
import { getClaudeUiState } from "@/lib/claude-ui-state";
import {
  resolveSettings,
  filterEscalatingDefaultMode,
  getSessionMessages,
  listSessions,
  query,
} from "@anthropic-ai/claude-agent-sdk";
import { probeVersion } from "@/lib/claude-probe.mjs";
import { spawnClaudeCodeProcess } from "@/lib/claude-spawn.mjs";
import { isAbsolute } from "node:path";
import { stat, realpath } from "node:fs/promises";
import { sameCwd } from "@/lib/cwd-match";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";
const { active } = registry;
const windows = new Map<string, number>();
// Result frames are not written to CLI history. Preserve only bounded,
// exact row matches across refreshes. Never attach a previous run's outcome
// to the latest message by position, summary or session ID alone.
const endings = new Map<string, { end: TurnEnd; reply?: string }>();
function historyTranscript(id: string, cwd: string) {
  return new Transcript(undefined, (uuid, reply) => {
    const saved = endings.get(JSON.stringify([id, cwd, uuid]));
    if (!saved) return;
    // A result-only SDK turn may echo just user_message_uuid. Permit
    // fallback only for the first matching reply, never a sibling branch.
    if (reply) {
      saved.reply ??= reply;
      if (saved.reply !== reply) return;
    }
    return saved.end;
  });
}
function rememberEnding(id: string, cwd: string, uuid: string | undefined, end: TurnEnd | undefined) {
  if (!uuid || !end || end === "unknown") return;
  endings.set(JSON.stringify([id, cwd, uuid]), { end });
  if (endings.size > 256) endings.delete(endings.keys().next().value!);
}
const rememberWindow = (id: string, model: string | undefined, total: number | undefined) => {
  if (!model || !total) return;
  if (windows.size >= 256) windows.delete(windows.keys().next().value!);
  windows.set(id + "|" + model, total);
};
const json = (body: unknown, status = 200) =>
  Response.json(body, { status, headers: { "Cache-Control": "no-store" } });
const failure = (error: string, status = 400) => json({ error }, status);
let versionCache: { executable: string; until: number; result: ReturnType<typeof probeVersion> } | undefined;
function catalogVersion() {
  const executable = cli();
  if (!versionCache || versionCache.executable !== executable || versionCache.until < Date.now()) {
    const result = probeVersion(executable, process.cwd(), 5000);
    versionCache = { executable, until: Date.now() + 60000, result };
    void result.then((probe) => {
      if (probe.status !== "ok" && versionCache?.result === result) versionCache = undefined;
    });
  }
  return versionCache.result;
}

export async function GET(req: Request) {
  if (!allowed(req)) return failure("仅限本机工作区", 403);
  try {
    const params = new URL(req.url).searchParams;
    const id = params.get("id"),
      cwd = params.get("cwd") ?? "";
    if (id !== null) {
      const job = currentJob(id);
      if (job && (await sameCwd(job.info.cwd, cwd))) return json({ messages: job.base, usage: job.live.usage });
      const session = await resolveClaudeSession(id, cwd);
      if (!session) return failure("找不到此项目的会话", 404);
      if (session.ambiguous) {
        const denied = await cwdAccessRefusal(session.cwd);
        if (denied) return denied;
      }
      const history = await commandHistory(id, session.cwd);
      const transcript = historyTranscript(id, session.cwd);
      let usage;
      for (const m of history) {
        transcript.accept(m.type, m.message, m.uuid, m.parent_tool_use_id);
        if (m.type === "assistant") usage = messageUsage(m.message) ?? usage;
      }
      await transcript.restoreSubagents(id, session.cwd);
      if (usage?.model) usage.total = windows.get(id + "|" + usage.model);
      return json({ messages: transcript.finish(), usage, ...(session.ambiguous && { readOnly: ambiguousSessionMessage }) });
    }
    const sessions = (await listSessions())
      .filter((s) => s.cwd)
      .map(({ sessionId, cwd, summary, customTitle, lastModified }) => ({
        sessionId,
        cwd,
        summary: sessionTitle(summary, customTitle),
        lastModified,
      }));
    const probe = await catalogVersion();
    if (probe.status !== "ok") return failure(probe.warning, 503);
    const version = probe.version;
    // Home is only a location hint for Markdown. Never validate or grant it here.
    let home: string | undefined;
    try {
      home = runtimeHome();
    } catch {
      // A missing OS profile should not prevent opening the session list.
    }
    return json({
      sessions,
      tasks: taskList(),
      uiState: await getClaudeUiState(),
      version,
      home,
      defaultCwd: process.env.CLAUDE_WEB_DESKTOP === "1" && home ? home : process.cwd(),
      ...modelSettings(),
    });
  } catch {
    return failure("读取失败，请检查本机 Claude Code 和会话目录", 500);
  }
}

export async function POST(req: Request) {
  if (!allowed(req)) return failure("仅限本机工作区", 403);
  const requestId = req.headers.get("x-claude-request");
  const preparing = new AbortController();
  if (requestId && !prepareSubmission(requestId, preparing)) return failure("重复提交", 409);
  const preparation = AbortSignal.any([req.signal, preparing.signal]);
  const cancelled = () => preparation.aborted;
  const cancellation = () => failure("提交已取消", 409);
  try {
    if (cancelled()) return cancellation();
    const {
      id,
      cwd: rawPath,
      prompt,
      trusted,
      model,
      effort,
      plan: requestedPlan,
      permissionMode: requestedMode = "strict",
      confirmBypass,
      toolPreset,
      attachments,
      directCliCommand,
    } = await req.json();
    if (cancelled()) return cancellation();
    let files;
    try {
      files = validateAttachments(attachments);
    } catch (error) {
      return failure(error instanceof Error ? error.message : "无效附件");
    }
    if (model !== undefined && !isModel(model)) return failure("模型名称无效");
    if (effort !== undefined && !isEffort(effort)) return failure("不支持的 Effort 等级");
    if (requestedPlan !== undefined && typeof requestedPlan !== "boolean") return failure("无效的计划模式");
    let mode = requestedMode;
    if (!validMode(mode) || (trusted !== true && mode !== "strict"))
      return failure("权限模式无效或项目尚未信任");
    let plan = requestedPlan === true || mode === "plan";
    if (
      mode === "bypassPermissions" &&
      !plan &&
      (confirmBypass?.id !== (id ?? "") || confirmBypass?.cwd !== rawPath)
    )
      return failure("跳过权限检查需要明确确认");
    if (plan && trusted !== true) return failure("请先确认项目信任再使用计划模式");
    if (typeof rawPath !== "string" || !isAbsolute(rawPath)) return failure("请输入绝对路径");
    let cwd = await realpath(rawPath);
    if (
      typeof cwd !== "string" ||
      !isAbsolute(cwd) ||
      !(await stat(cwd)).isDirectory() ||
      typeof prompt !== "string" ||
      (!prompt.trim() && !files.length) ||
      prompt.length > 100000
    )
      return failure("请检查项目路径和消息");
    if (id !== undefined && (typeof id !== "string" || !id)) return failure("会话与项目不匹配", 404);
    if (cancelled()) return cancellation();
    if (id && active.has(id)) return failure("会话正在运行", 409);
    if (directCliCommand !== undefined && (directCliCommand !== true || !canSendDirectCliCommand(prompt)))
      return failure("此命令不支持直接交给 Claude Code");
    if (directCliCommand && trusted !== true) return failure("请先信任项目", 403);
    let commandPrompt = directCliCommand ? prompt : normalizeCommandAlias(prompt);
    const discoverAlias = trusted === true && commandPrompt !== prompt;
    if (discoverAlias || directCliCommand) {
      const denied = await cwdAccessRefusal(cwd);
      if (cancelled()) return cancellation();
      if (denied) return denied;
    }
    if (id) {
      const session = await resolveClaudeSession(id, cwd).catch(() => undefined);
      if (!session) return failure("会话与项目不匹配", 404);
      if (session.ambiguous) return failure(ambiguousSessionMessage, 409);
      cwd = session.cwd;
    }
    if (cancelled()) return cancellation();
    let approvalMode = mode;
    if (mode === "inherit" && !plan) {
      const resolved = await resolveSettings({ cwd, settingSources: ["user", "project", "local"] });
      if (cancelled()) return cancellation();
      const filtered = filterEscalatingDefaultMode(resolved).permissions?.defaultMode;
      if (
        resolved.effective.permissions?.defaultMode === "bypassPermissions" ||
        filtered === "bypassPermissions"
      )
        mode = "default";
      if (filtered === "plan") plan = true;
      // The Web hook runs before the CLI's checks. Honor dontAsk there while
      // letting the CLI continue to resolve the inherited mode on its own.
      approvalMode = mode === "inherit" && filtered === "dontAsk" ? "dontAsk" : mode;
    }
    const toolSet = resolveTools(toolPreset, trusted === true, plan);
    if (!toolSet) return failure("无效工具预设");
    const env = claudeEnvironment();
    const executable = cli();
    const managed = req.headers.get("x-claude-background") === "1";
    const sessionId: string = id || randomUUID();
    const abortController = new AbortController();
    if (id && await cliBusy(id)) return failure("CLI 正在处理此会话，请稍后再发送", 409);
    // Reserve after async validation and before starting a discovery subprocess.
    if (cancelled()) return cancellation();
    if (active.has(sessionId)) return failure("会话正在运行", 409);
    active.add(sessionId);
    if (discoverAlias) {
      try {
        const commands = await commandCatalog(cwd, env, preparation);
        if (commands.some((c) => c.name === "auto-compact")) commandPrompt = prompt;
      } catch {
        active.delete(sessionId);
        if (cancelled()) return cancellation();
        return failure("无法确认项目中的 /auto-compact 命令，请重试", 503);
      }
      if (cancelled()) {
        active.delete(sessionId);
        return cancellation();
      }
    }
    const execute = async (send: (event: TaskEvent) => void) => {
      const output = turnOutput(commandPrompt);
      const transcript = new Transcript((tool) => send({ tool }));
      const permissions = createPermissions(cwd, abortController.signal, send, transcript.update, approvalMode);
      let usage: ReturnType<typeof messageUsage>;
      let replyUuid: string | undefined, promptUuid: string | undefined, streamedEnd: TurnEnd | undefined;
      let synthetic = false, commandOutput = false;
      let current = sessionId, partial = false;
      let completion: TaskEvent | undefined;
      const reply = replyText(commandPrompt, (delta) => {
        partial = true;
        send({ delta });
      });
      try {
        const servers =
          trusted === true && !plan && toolPreset !== "readonly" && !Array.isArray(toolPreset)
            ? await approvedServers(cwd)
            : {};
        abortController.signal.throwIfAborted();
        const run = query({
          prompt: attachmentPrompt(commandPrompt, files, sessionId, true),
          options: {
            cwd,
            env,
            resume: id,
            sessionId: id ? undefined : sessionId,
            model,
            effort,
            pathToClaudeCodeExecutable: executable,
            spawnClaudeCodeProcess,
            settingSources: trusted === true ? ["user", "project", "local"] : ["user"],
            systemPrompt: { type: "preset", preset: "claude_code" },
            tools: toolSet,
            ...(trusted === true
              ? {
                  canUseTool: permissions.canUseTool,
                  hooks: permissions.hooks,
                }
              : {}),
            strictMcpConfig: true,
            mcpServers: servers,
            ...(trusted === true && !plan && mode === "inherit"
              ? {}
              : {
                  permissionMode: plan
                    ? "plan"
                    : trusted === true
                      ? mode === "strict" || mode === "inherit"
                        ? "default"
                        : mode
                      : "dontAsk",
                }),
            ...(!plan && mode === "bypassPermissions" ? { allowDangerouslySkipPermissions: true } : {}),
            includePartialMessages: true,
            enableFileCheckpointing: true,
            persistSession: true,
            abortController,
          },
        });
        const liveJob = managed ? currentJob(sessionId) : undefined;
        if (liveJob && liveJob.controller === abortController) {
          liveJob.controls = {
            stopTask: (task) => run.stopTask(task),
            backgroundTasks: (tool) => run.backgroundTasks(tool),
          };
        }
        for await (const m of run) {
          // SDK task notifications and system notices may follow a result.
          if (completion && m.type !== "system") continue;
          if (transcript.handleSubagent(m)) continue;
          const replaced = m.type === "assistant" ? m.supersedes
            : m.type === "system" && m.subtype === "model_refusal_fallback" && m.scope !== "local"
              ? m.retracted_message_uuids : undefined;
          if (replaced?.length && transcript.retract(replaced)) {
            reply.retract(replaced);
            streamedEnd = undefined;
            // Only rebuild this turn's visible assistant rows. Do not forward
            // raw SDK frames, the prompt, pending slash text or attachments.
            const replaceTurn = transcript.messages
              .filter((row) => row.role === "assistant" && (!row.uuid || !reply.pending(row.uuid)))
              .map(({ text, tool, commandOutput, commandName, commandError }) => ({
                role: "assistant", text, tool, commandOutput, commandName, commandError,
              }));
            partial = replaceTurn.some((row) => !!row.text && !row.commandOutput);
            send({ replaceTurn });
          }
          if (m.type === "stream_event") {
            if (m.event.type === "message_start") {
              streamedEnd = undefined;
              synthetic = false;
            }
            if (m.event.type === "message_delta") streamedEnd = turnEndReason(m.event.delta);
            promptUuid = m.user_message_uuid ?? promptUuid;
            reply.stream(m);
            synthetic ||= reply.blocked;
          }
          if (m.type === "system" && m.subtype === "init") {
            current = m.session_id;
            active.add(current);
            send({
              id: current,
              cwd,
              model: m.model,
              mode: m.permissionMode,
              tools: m.tools,
              mcp: m.mcp_servers?.map((s) => s.name),
            });
          }
          if (m.type === "system" && (m.subtype === "informational" || m.subtype === "local_command_output")) {
            for (const event of output.banner(m)) {
              if (m.subtype === "local_command_output") {
                reply.flush(true);
                partial = commandOutput = true;
              }
              appendDelta(transcript.messages, event);
              send(event);
            }
          }
          if (m.type === "user") {
            const content = m.message.content;
            const singleResult = Array.isArray(content) &&
              content.filter((block) => block?.type === "tool_result").length === 1;
            transcript.accept(
              m.type,
              {
                ...m.message,
                literalInput: m.origin?.kind === "human",
                taskProtocol: m.origin?.kind === "task-notification" || m.isSynthetic,
              },
              m.uuid,
              m.parent_tool_use_id,
              singleResult ? m.tool_use_result : undefined,
            );
          }
          if (m.type === "assistant") {
            replyUuid = m.uuid;
            promptUuid = m.user_message_uuid ?? promptUuid;
            const message = reply.assistant(m, commandOutput);
            synthetic = !!assistantFailure(message);
            transcript.accept(m.type, message, m.uuid, m.parent_tool_use_id);
            usage = messageUsage(m.message) ?? usage;
            if (usage) send({ usage });
          }
          if (m.type === "result") {
            reply.flush(commandOutput || (m.subtype === "success" && !!m.local_command));
            promptUuid = m.user_message_uuid ?? promptUuid;
            const prior = transcript.lastEnd && transcript.lastEnd !== "unknown" ? transcript.lastEnd : streamedEnd;
            // SDK success + is_error normally carries a diagnostic. Only
            // completed, explicitly unchecked denials can carry final text.
            const denied = m.subtype === "success" && m.is_error && !m.local_command &&
              !synthetic && m.api_error_status == null && m.terminal_reason === "completed" &&
              m.stop_reason === "end_turn" && m.permission_denials?.some((d) =>
                d.auto_mode_unchecked === "no_check_in_session" || d.auto_mode_unchecked === "no_verdict" ||
                d.auto_mode_unchecked === "nobody_to_ask");
            const turnEnd = denied ? "permission_denied" : turnEndReason(m, prior);
            transcript.finish({ awaitNotifications: true });
            if (m.subtype !== "success" || (m.is_error && !m.local_command && !denied)) {
              rememberEnding(m.session_id, cwd, replyUuid ?? promptUuid, turnEnd);
              completion = { turnEnd, error: turnNotice(turnEnd, true) };
              break;
            }
            const display = (!partial || (!commandOutput && !m.local_command && reply.needsResult(m.result))) &&
              output.firstResult(m);
            if (display && m.local_command) {
              for (const event of commandEvents(m.result, m.local_command, m.is_error)) send(event);
            } else if (display && (!m.is_error || denied) && !synthetic && turnEnd !== "error") {
              const unavailable = /^\/([^\s]+) isn't available in this environment/.exec(m.result);
              if (unavailable) {
                commandOutput = true;
                send({
                  delta: m.result,
                  commandOutput: true,
                  commandName: unavailable[1],
                  commandError: true,
                });
              } else send({ delta: m.result });
            }
            // Some CLI builds fill in usage only as the turn is persisted.
            // SDK limit counts from the start, not the tail of the transcript.
            if (!usage) {
              const rows = await getSessionMessages(m.session_id, { dir: cwd }).catch(() => []);
              for (let i = rows.length - 1; i >= 0; i--) {
                if (rows[i].type !== "assistant") continue;
                usage = messageUsage(rows[i].message);
                if (usage) break;
              }
            }
            const entries = Object.entries(m.modelUsage ?? {});
            const model = usage?.model ?? entries[0]?.[0];
            const stats = m.modelUsage?.[model ?? ""] ?? (entries.length === 1 ? entries[0][1] : undefined);
            const total = stats?.contextWindow;
            // Result.usage sums tool turns, so it cannot stand in for the context size.
            if (usage && total) usage.total = total;
            const snapshot = await Promise.race([
              run.getContextUsage({ detail: "summary" }).catch(() => null),
              new Promise<null>((resolve) => setTimeout(() => resolve(null), 1200)),
            ]);
            if (snapshot?.totalTokens && snapshot.rawMaxTokens)
              usage = { used: snapshot.totalTokens, total: snapshot.rawMaxTokens, model: snapshot.model };
            rememberWindow(m.session_id, model, usage?.total);
            const end = m.local_command || commandOutput ? undefined : turnEnd;
            rememberEnding(m.session_id, cwd, replyUuid ?? promptUuid, end);
            completion = { id: m.session_id, usage, done: true, turnEnd: end };
          }
        }
        if (!completion) throw Error();
        transcript.finish();
      } catch {
        if (!completion && !abortController.signal.aborted) {
          reply.flush();
          const turnEnd = turnEndReason({ is_error: true }, transcript.lastEnd);
          rememberEnding(current, cwd, replyUuid ?? promptUuid, turnEnd);
          completion = { turnEnd, error: turnNotice(turnEnd, true) };
        }
      } finally {
        if (abortController.signal.aborted)
          rememberEnding(current, cwd, replyUuid ?? promptUuid, "stopped");
        permissions.close();
        active.delete(current);
        active.delete(sessionId);
      }
      // Both the direct reader and the background subscriber treat this as
      // final. Drain system notifications and tool updates before sending it.
      if (completion && !abortController.signal.aborted) send(completion);
    };
    if (managed) {
      const base = historyTranscript(sessionId, cwd);
      try {
        if (id) {
          const history = await commandHistory(id, cwd);
          preparation.throwIfAborted();
          for (const m of history)
            base.accept(m.type, m.message, m.uuid, m.parent_tool_use_id);
          await base.restoreSubagents(id, cwd);
          preparation.throwIfAborted();
        }
      } catch {
        active.delete(sessionId);
        if (cancelled()) return cancellation();
        return failure("无法读取原会话", 409);
      }
      const messages = base.finish();
      const text = prompt.trim() || "请查看所附文件。";
      messages.push({ role: "user", text, attachments: files });
      if (cancelled()) {
        active.delete(sessionId);
        return cancellation();
      }
      const job = startJob(
        sessionId,
        cwd,
        messages,
        text.slice(0, 90),
        abortController,
        requestId ?? undefined,
      );
      void execute((event) => publish(job, event)).finally(() => completeJob(job));
      return json({ task: job.info }, 202);
    }
    if (req.signal.aborted) abortController.abort();
    req.signal.addEventListener("abort", () => abortController.abort(), { once: true });
    const stream = new ReadableStream({
      cancel() {
        abortController.abort();
      },
      async start(controller) {
        await execute((event) => {
          if (!abortController.signal.aborted)
            controller.enqueue(new TextEncoder().encode(JSON.stringify(event) + "\n"));
        });
        if (!abortController.signal.aborted) controller.close();
      },
    });
    return new Response(stream, {
      headers: {
        "Content-Type": "application/x-ndjson",
        "Cache-Control": "no-store",
      },
    });
  } catch {
    if (cancelled()) return cancellation();
    return failure("请检查项目目录、Claude Code 路径及用户配置");
  } finally {
    if (requestId) releaseSubmission(requestId, preparing);
  }
}
