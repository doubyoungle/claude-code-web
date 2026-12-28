import { MarkdownBody } from "@/components/MarkdownBody";
import { stripAnsi } from "@/lib/ansi";
import type { FileLinkTarget } from "@/lib/file-links";
import { commandMarkdown } from "./command-format.mjs";
import type { Message } from "./types";
import styles from "./CommandOutput.module.css";

// Only summarize a whole successful report with no additional hook data.
const successfulHook =
  /^(Compacted\s+)?([A-Z][a-zA-Z0-9]+) \[[^\r\n]+\] completed successfully(?::\s*\{\})?\s*$/;
const failedHook =
  /^(?:Compacted\s+)?[A-Z][a-zA-Z0-9]+(?: \[[^\r\n]+\])? (?:hook )?(?:failed|error|timed out)\b/im;

export function CommandOutput({
  message,
  located,
  cwd,
  onOpenFile,
}: {
  message: Message;
  located: boolean;
  cwd?: string;
  onOpenFile?: (filePath: string, target?: FileLinkTarget) => void;
}) {
  const text = stripAnsi(message.text);
  const name = message.commandName?.replace(/^\//, "");
  const failed = message.commandError || failedHook.test(text);
  const hook = !failed && successfulHook.exec(text.trim());
  // Context is a native Markdown report. Other outputs often contain shell
  // syntax and aligned columns that must survive literally, including spaces.
  const body =
    commandMarkdown(name, failed) && text.length <= 100_000 ? (
      <MarkdownBody cwd={cwd} onOpenFile={onOpenFile}>
        {text}
      </MarkdownBody>
    ) : (
      <pre className={styles.output} data-command-error={failed || undefined}>
        {text}
      </pre>
    );
  const long = text.length > 1200 || text.split("\n", 14).length > 12;
  if (failed || (!hook && !long)) return body;
  return (
    <details className={styles.details} open={located || undefined}>
      <summary>
        {hook
          ? (hook[1] ? "上下文已压缩 · " : "") + hook[2] + " 执行成功"
          : (name ? "/" + name : "命令") + " 输出 · " + text.length + " 字符"}
      </summary>
      {body}
    </details>
  );
}
