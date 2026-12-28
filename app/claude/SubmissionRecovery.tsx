"use client";

import { useCallback, useEffect, useRef, useState } from "react";
import { maxFiles, maxTotal } from "./attachment-content.mjs";
import type { ClaudeAttachment } from "./types";

export interface RecoverableSubmission {
  key: string;
  draftKey: string;
  text: string;
  files: ClaudeAttachment[];
  uncertain: boolean;
}
export function mergeSubmission(
  submission: RecoverableSubmission,
  draft: string,
  existing: ClaudeAttachment[],
  append: boolean,
) {
  if (!append && (draft || existing.length)) return null;
  const files = append ? [...existing, ...submission.files] : submission.files;
  const bytes = files.reduce((total, { data }) =>
    total + data.length * 3 / 4 - (data.endsWith("==") ? 2 : data.endsWith("=") ? 1 : 0), 0);
  if (files.length > maxFiles || bytes > maxTotal) return null;
  const text = append && draft && submission.text ? draft + "\n\n" + submission.text : draft || submission.text;
  return { text, files };
}

export function useSubmissionRecovery(draftKey: string, check: (key: string) => Promise<boolean>) {
  const [records, setRecords] = useState<RecoverableSubmission[]>([]);
  const [checking, setChecking] = useState<Set<string>>(() => new Set());
  const inFlight = useRef(new Set<string>());
  const attempted = useRef(new Set<string>());
  const latestCheck = useRef(check);
  useEffect(() => { latestCheck.current = check; }, [check]);
  const remove = useCallback((key: string) => {
    setRecords(prev => prev.filter(record => record.key !== key));
    attempted.current.delete(key);
  }, []);
  const recheck = useCallback(async (key: string) => {
    if (inFlight.current.has(key)) return;
    inFlight.current.add(key);
    setChecking(new Set(inFlight.current));
    try {
      if (await latestCheck.current(key)) remove(key);
    } catch {
      // Missing receipts, restarts, and transport errors leave the outcome unknown.
    } finally {
      inFlight.current.delete(key);
      setChecking(new Set(inFlight.current));
    }
  }, [remove]);

  useEffect(() => {
    for (const record of records) {
      if (!record.uncertain || attempted.current.has(record.key)) continue;
      attempted.current.add(record.key);
      void recheck(record.key);
    }
    if (!records.length) return;
    const onOnline = () => {
      for (const record of records) if (record.uncertain) void recheck(record.key);
    };
    const warn = (event: BeforeUnloadEvent) => {
      event.preventDefault();
      event.returnValue = true;
    };
    window.addEventListener("online", onOnline);
    window.addEventListener("beforeunload", warn);
    return () => {
      window.removeEventListener("online", onOnline);
      window.removeEventListener("beforeunload", warn);
    };
  }, [records, recheck]);

  return {
    records: records.filter(record => record.draftKey === draftKey),
    checking,
    add: (record: RecoverableSubmission) => setRecords(prev => [...prev, record]),
    remove,
    recheck,
  };
}

export function SubmissionRecovery({
  record, busy, checking, check, restore, discard,
}: {
  record: RecoverableSubmission;
  busy: boolean;
  checking: boolean;
  check: () => void;
  restore: (append: boolean) => void;
  discard: () => void;
}) {
  return (
    <details>
      <summary>{record.uncertain ? "消息发送状态尚未确认" : "有一条消息可以恢复"}</summary>
      <p className="whitespace-pre-wrap break-words">{record.text}</p>
      {record.files.length > 0 && (
        <ul>{record.files.map((file, i) => <li key={i}>{file.name}</li>)}</ul>
      )}
      {record.uncertain && (
        <button type="button" disabled={checking} onClick={check}>重新检查</button>
      )}
      <button type="button" disabled={busy} onClick={() => restore(false)}>恢复到输入框</button>
      <button type="button" disabled={busy} onClick={() => restore(true)}>追加到输入框</button>
      <button type="button" onClick={discard}>忽略</button>
    </details>
  );
}
