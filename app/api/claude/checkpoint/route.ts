import { cwdAccessRefusal } from "@/lib/file-access";
import { stripTaskNotifications } from "@/lib/claude-command.mjs";
import { getSessionMessages, query } from "@anthropic-ai/claude-agent-sdk";
import { claudeExecutable } from "../../../../lib/claude-env.mjs";
import { spawnClaudeCodeProcess } from "@/lib/claude-spawn.mjs";
import { createHash } from "node:crypto";
import { isAbsolute, resolve } from "node:path";
import { lstat } from "node:fs/promises";
import { claudeEnvironment } from "@/lib/claude-env.mjs";
import { allowed } from "../access";
import { cliBusy } from "../cli-busy";
import { registry } from "../permissions";
import { sessionIdPattern } from "../watch/observer";
import { snapshots, previewFiles } from "./history";
import { currentJob } from "../tasks/store";
import { ambiguousSessionMessage, resolveClaudeSession } from "@/lib/claude-session-location";
import { checkpointTimeouts } from "./timeouts";

export const runtime = "nodejs";

function fail(error: string, status = 400) {
  return Response.json({ error }, { status });
}

function isUserPrompt(message: unknown) {
  const content = (message as { content?: unknown })?.content;
  if (typeof content === "string") {
    const value = content.trim();
    return !!stripTaskNotifications(value).trim();
  }
  if (!Array.isArray(content) || !content.length) return false;
  if (content.some((block) => block?.type === "tool_result")) return false;
  return content.some(
    (block) =>
      block?.type === "image" ||
      block?.type === "document" ||
      (block?.type === "text" &&
        typeof block.text === "string" &&
        block.text.trim() &&
        !!stripTaskNotifications(block.text).trim()),
  );
}

async function inspect(run: ReturnType<typeof query>, id: string, cwd: string, uuid: string) {
  const preview = await run.rewindFiles(uuid, { dryRun: true });
  if (!preview.canRewind) return { error: preview.error || "该消息没有可用的文件检查点" } as const;
  const files = [...(preview.filesChanged ?? [])].sort();
  const stats = await Promise.all(
    files.map(async (path) => {
      const info = await lstat(resolve(cwd, path), { bigint: true }).catch((error) => {
        if (error.code === "ENOENT") return null;
        throw error;
      });
      return info ? [String(info.ino), String(info.size), String(info.mtimeNs), String(info.ctimeNs)] : null;
    }),
  );
  const normalized = {
    canRewind: true,
    filesChanged: files,
    insertions: preview.insertions ?? 0,
    deletions: preview.deletions ?? 0,
    skippedForFailedBackup: preview.skippedForFailedBackup ?? 0,
  };
  const { backups } = await snapshots(id, cwd, uuid);
  const diffs = await previewFiles(id, cwd, files, backups);
  const fingerprint = createHash("sha256")
    .update(JSON.stringify({ id, cwd, uuid, preview: normalized, stats, diffs }))
    .digest("hex");
  return { preview: { ...preview, ...normalized, diffs, fingerprint }, files, fingerprint } as const;
}

export async function POST(request: Request) {
  if (!allowed(request)) return fail("仅限本机工作区", 403);
  const { id, cwd: requestedCwd, uuid, action, confirm } = (await request.json().catch(() => null)) ?? {};
  if (
    typeof id !== "string" ||
    !sessionIdPattern.test(id) ||
    typeof uuid !== "string" ||
    !sessionIdPattern.test(uuid) ||
    typeof requestedCwd !== "string" ||
    !isAbsolute(requestedCwd) ||
    !(action === "timeline" || action === "preview" || action === "restore") ||
    (action === "restore" && (typeof confirm !== "string" || !/^[a-f0-9]{64}$/.test(confirm)))
  )
    return fail("检查点参数无效");
  const denied = await cwdAccessRefusal(requestedCwd);
  if (denied) return denied;
  if (registry.active.has(id) || currentJob(id)) return fail("会话正在运行，请稍后重试", 409);
  registry.active.add(id);
  let abortController: AbortController | undefined;
  let run: ReturnType<typeof query> | undefined;
  let finish: (() => void) | undefined;
  let timer: ReturnType<typeof setTimeout> | undefined;
  const armTimeout = (ms: number) => {
    if (timer) clearTimeout(timer);
    timer = setTimeout(() => abortController?.abort(), ms);
  };
  // A disconnected read can stop immediately. An accepted restore must finish
  // under the session lock even if its confirmation dialog was closed.
  const cancelRead = () => abortController?.abort();
  if (action !== "restore") request.signal.addEventListener("abort", cancelRead, { once: true });
  try {
    if (action !== "restore") request.signal.throwIfAborted();
    const location = await resolveClaudeSession(id, requestedCwd);
    if (!location) return fail("找不到该项目中的真实用户消息", 404);
    if (location.ambiguous && action !== "timeline") return fail(ambiguousSessionMessage, 409);
    const { cwd } = location;
    const history = await getSessionMessages(id, { dir: cwd });
    if (action !== "restore") request.signal.throwIfAborted();
    const message = history.find((row) => row.uuid === uuid && row.type === "user");
    if (!message || !isUserPrompt(message.message))
      return fail("找不到该项目中的真实用户消息", 404);
    if (action === "timeline") {
      const { points } = await snapshots(id, cwd, uuid);
      const timeline = history
        .filter((row) => row.type === "user" && isUserPrompt(row.message) && points.has(row.uuid))
        .map((row) => {
          const content = (row.message as { content: unknown }).content;
          const prompt =
            typeof content === "string"
              ? content
              : Array.isArray(content)
                ? content.filter((b) => b?.type === "text").at(-1)?.text
                : "";
          return {
            uuid: row.uuid,
            title: typeof prompt === "string" ? prompt.slice(0, 110) : "附件",
            ...points.get(row.uuid),
          };
        });
      return Response.json({ timeline }, { headers: { "Cache-Control": "no-store" } });
    }
    if (await cliBusy(id)) return fail("CLI 正在处理此会话，请稍后重试", 409);
    if (action !== "restore") request.signal.throwIfAborted();
    abortController = new AbortController();
    const closed = new Promise<void>((resolve) => {
      finish = resolve;
    });
    armTimeout(checkpointTimeouts.preview);
    run = query({
      prompt: (async function* () {
        await closed;
      })(),
      options: {
        cwd,
        env: claudeEnvironment(),
        resume: id,
        enableFileCheckpointing: true,
        tools: [],
        strictMcpConfig: true,
        settingSources: ["user"],
        settings: { disableAllHooks: true },
        settingsDelivery: "initialize",
        permissionMode: "dontAsk",
        pathToClaudeCodeExecutable: claudeExecutable(),
        spawnClaudeCodeProcess,
        abortController,
      },
    });
    const snapshot = await inspect(run, id, cwd, uuid);
    if ("error" in snapshot && typeof snapshot.error === "string") return fail(snapshot.error, 409);
    if (!("preview" in snapshot)) return fail("该消息没有可用的文件检查点", 409);
    if (action === "preview") return Response.json(snapshot.preview);
    if (!snapshot.files.length) return fail("没有可回滚的文件变更", 409);
    // Recheck after preview confirmation so files, links and backup state must
    // still match the exact snapshot the user reviewed.
    if (snapshot.fingerprint !== String(confirm)) return fail("文件或检查点已改变，请重新预览", 409);
    // Another CLI may have started while the dry run was reading the backups.
    if (await cliBusy(id)) return fail("CLI 正在处理此会话，请稍后重试", 409);
    armTimeout(checkpointTimeouts.restore);
    const result = await run.rewindFiles(uuid);
    if (!result.canRewind) return fail(result.error || "无法恢复，请检查文件状态", 409);
    return Response.json(result);
  } catch {
    return fail("无法读取或恢复检查点，请检查本机 Claude Code 和文件状态", 500);
  } finally {
    request.signal.removeEventListener("abort", cancelRead);
    registry.active.delete(id);
    finish?.();
    if (timer) clearTimeout(timer);
    run?.close();
  }
}
