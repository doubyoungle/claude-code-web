"use client";

import { useLayoutEffect, useRef, useState } from "react";
import { revealHiddenCharacters as visible } from "@/lib/mcp-server-display";
import { listenForStackedDialogEscape } from "@/lib/stacked-dialog";
import type { ClaudeApproval } from "./types";
import styles from "./Approval.module.css";

type Props = {
  request: ClaudeApproval;
  onStop: () => void;
  onLater?: () => void;
  onDecision: (allow: boolean, answers?: Record<string, string>) => Promise<void>;
};

type Question = {
  question: string;
  multiSelect?: boolean;
  options: { label: string; description?: string; preview?: string }[];
};

function parseQuestions(input: unknown): Question[] {
  if (!Array.isArray(input) || !input.length || input.length > 4) return [];
  const valid = input.every(
    (q) =>
      typeof q?.question === "string" &&
      q.question.trim() &&
      Array.isArray(q.options) &&
      q.options.every(
        (opt: Question["options"][number]) => typeof opt?.label === "string" && opt.label.trim(),
      ),
  );
  if (!valid || new Set(input.map((q) => q.question)).size !== input.length) return [];
  return input;
}

const fieldNames = new Map([
  ["command", "命令"],
  ["file_path", "文件路径"],
  ["content", "写入内容"],
  ["old_string", "替换前"],
  ["new_string", "替换后"],
  ["replace_all", "全部替换"],
  ["description", "工具说明"],
  ["timeout", "超时（毫秒）"],
  ["run_in_background", "后台运行"],
]);

function Parameters({ input }: { input: Record<string, unknown> }) {
  const entries = Object.entries(input);
  if (!entries.length) return <p className="project-trust-text">无参数</p>;
  return (
    <dl>
      {entries.map(([key, value]) => {
        const text = typeof value === "string" ? value : JSON.stringify(value, null, 2);
        const diff = key === "old_string" ? styles.removed : key === "new_string" ? styles.added : "";
        return (
          <div key={key}>
            <dt className="project-trust-text">{fieldNames.get(key) || visible(key)}</dt>
            <dd>
              <pre dir="ltr" className={`project-trust-path ${styles.code} ${diff}`}>
                {text === "" ? '""' : text.split("\n").map(visible).join("\n")}
              </pre>
            </dd>
          </div>
        );
      })}
    </dl>
  );
}

// A new request must never inherit selections or an in-flight decision.
export function Approval(props: Props) {
  return <ApprovalDialog key={props.request.requestId} {...props} />;
}

function ApprovalDialog({ request: { cwd, tool }, onStop, onLater, onDecision }: Props) {
  const asking = tool.name === "AskUserQuestion";
  const questions = asking ? parseQuestions(tool.input.questions) : [];
  const [choices, setChoices] = useState<string[][]>(() => questions.map(() => []));
  const [free, setFree] = useState<string[]>(() => questions.map(() => ""));
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  const dialog = useRef<HTMLDialogElement>(null);
  const locked = useRef(false);
  const reject = useRef<HTMLButtonElement>(null);

  useLayoutEffect(() => {
    const el = dialog.current!;
    el.showModal();
    el.focus({ preventScroll: true });
    const stop = listenForStackedDialogEscape(document, () => reject.current?.click());
    return () => {
      stop();
      el.close();
    };
  }, []);

  const answers = Object.fromEntries(
    questions.map((q, i) => [q.question, [...choices[i], free[i].trim()].filter(Boolean).join(", ")]),
  );
  const ready = !asking || (questions.length > 0 && Object.values(answers).every(Boolean));

  async function decide(allow: boolean) {
    if (locked.current || (allow && !ready)) return;
    locked.current = true;
    setBusy(true);
    setError("");
    try {
      await onDecision(allow, allow && asking ? answers : undefined);
    } catch (err) {
      setError(err instanceof Error ? err.message : "提交失败，请重试。");
      setBusy(false);
      locked.current = false;
    }
  }

  return (
    <dialog
      ref={dialog}
      aria-labelledby="claude-approval-title"
      className={`project-trust-dialog motion-open-dialog ${styles.dialog}`}
      onCancel={(e) => {
        e.preventDefault();
        void decide(false);
      }}
    >
      <div className="project-trust-body">
        <div className="project-trust-content">
          <h2 id="claude-approval-title" className="project-trust-title">
            {asking ? "Claude 需要你的回答" : `允许 Claude 使用 ${visible(tool.name)} 吗？`}
          </h2>
          <p className="project-trust-text">请求发出 5 分钟后自动拒绝。工作目录如下。</p>
          <code className="project-trust-path">{visible(cwd)}</code>
          {!questions.length && <Parameters input={tool.input} />}
          {asking && !questions.length && <p role="alert">问题格式无效，请拒绝这次请求。</p>}
          {questions.map((q, index) => (
            <fieldset key={index} disabled={busy} className={styles.question}>
              <legend>
                {visible(q.question)}
                {q.multiSelect && "（可多选）"}
              </legend>
              {q.options.map((option, n) => (
                <label key={n} className={styles.choice}>
                  <input
                    type={q.multiSelect ? "checkbox" : "radio"}
                    name={`question-${index}`}
                    checked={choices[index].includes(option.label)}
                    onChange={(e) => {
                      const checked = e.currentTarget.checked;
                      setChoices((prev) =>
                        prev.map((old, i) => {
                          if (i !== index) return old;
                          if (!q.multiSelect) return [option.label];
                          return checked ? [...old, option.label] : old.filter((s) => s !== option.label);
                        }),
                      );
                      if (!q.multiSelect) setFree((prev) => prev.map((v, i) => (i === index ? "" : v)));
                    }}
                  />
                  <span>
                    {visible(option.label)}
                    {typeof option.description === "string" && <small>{visible(option.description)}</small>}
                    {typeof option.preview === "string" && (
                      <code className="project-trust-path">
                        {option.preview.split("\n").map(visible).join("\n")}
                      </code>
                    )}
                  </span>
                </label>
              ))}
              <input
                aria-label={`问题 ${index + 1} 自定义回答`}
                className={styles.free}
                placeholder="其他回答"
                value={free[index]}
                onChange={(e) => {
                  const text = e.currentTarget.value;
                  setFree((prev) => prev.map((v, i) => (i === index ? text : v)));
                  if (text && !q.multiSelect)
                    setChoices((prev) => prev.map((v, i) => (i === index ? [] : v)));
                }}
              />
            </fieldset>
          ))}
        </div>
      </div>
      {error && (
        <p role="alert" className="project-trust-error">
          {error}
        </p>
      )}
      <div className="project-trust-footer">
        {onLater && (
          <button type="button" className="project-trust-button" onClick={onLater}>
            稍后处理
          </button>
        )}
        <button type="button" className={"project-trust-button " + styles.stop} onClick={onStop}>
          停止任务
        </button>
        <button
          ref={reject}
          type="button"
          className="project-trust-button"
          disabled={busy}
          onClick={() => void decide(false)}
        >
          拒绝
        </button>
        <button
          type="button"
          className="project-trust-button is-primary"
          disabled={busy || !ready}
          aria-busy={busy}
          onClick={() => void decide(true)}
        >
          {asking ? "提交回答" : "允许一次"}
        </button>
      </div>
    </dialog>
  );
}
