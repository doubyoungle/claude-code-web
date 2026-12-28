import { getSessionInfo, getSubagentMessages, listSubagents } from "@anthropic-ai/claude-agent-sdk";
import { isAbsolute } from "node:path";
import { allowed } from "../access";
import { sessionIdPattern } from "../watch/observer";
import { currentJob } from "../tasks/store";
import { Transcript } from "../messages";
import type { ClaudeTool } from "@/app/claude/types";
import { sameCwd } from "@/lib/cwd-match";

export const runtime = "nodejs";

function fail(error: string, status = 400) {
  return Response.json({ error }, { status });
}

function findAgent(tool: ClaudeTool | undefined, toolId: string): ClaudeTool | undefined {
  if (!tool) return;
  if (tool.id === toolId && /^(agent|task)$/i.test(tool.name)) return tool;
  for (const child of tool.children ?? []) {
    const result = findAgent(child, toolId);
    if (result) return result;
  }
}

export async function POST(request: Request) {
  if (!allowed(request)) return fail("仅限本机工作区", 403);
  const { id, cwd, action, agentId, runId, toolId } = (await request.json().catch(() => null)) ?? {};
  if (
    typeof id !== "string" ||
    !sessionIdPattern.test(id) ||
    typeof cwd !== "string" ||
    !isAbsolute(cwd) ||
    typeof agentId !== "string" ||
    !/^[\w-]{1,200}$/.test(agentId) ||
    !["history", "stop", "background"].includes(action)
  )
    return fail("子代理参数无效");
  try {
    const job = currentJob(id);
    if (action === "history") {
      const opts = { dir: cwd };
      const info = await getSessionInfo(id, opts);
      if (
        !info ||
        !(await sameCwd(info.cwd, cwd)) ||
        info.sessionId !== id ||
        !(await listSubagents(id, opts)).includes(agentId)
      )
        return fail("尚无可读取的子代理记录", 404);
      const rows = await getSubagentMessages(id, agentId, opts);
      const history = new Transcript();
      for (const row of rows) history.accept(row.type, row.message, row.uuid);
      return Response.json({ messages: history.messages }, { headers: { "Cache-Control": "no-store" } });
    }
    if (
      typeof toolId !== "string" ||
      !toolId ||
      !job?.controls ||
      job.info.runId !== runId ||
      !(await sameCwd(job.info.cwd, cwd)) ||
      job.controller.signal.aborted
    )
      return fail("此轮任务已结束或已更换", 409);
    const tool = job.live.turn.map((row) => findAgent(row.tool, toolId)).find(Boolean);
    if (!tool?.agent || tool.agent.id !== agentId || tool.agent.status !== "running" || agentId === toolId)
      return fail("子代理已结束或尚未收到任务标识", 409);
    if (action === "stop") await job.controls.stopTask(agentId);
    else if (tool.agent.background || !(await job.controls.backgroundTasks(toolId)))
      return fail("没有匹配的前台子代理", 409);
    return Response.json({ ok: true });
  } catch {
    return fail("无法操作此子代理，请检查任务状态及 CLI 支持情况", 409);
  }
}
