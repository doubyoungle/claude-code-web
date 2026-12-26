import { useEffect, useMemo, useState } from "react";
import type { Message } from "./types";
import { taskProgress } from "./progress";
import styles from "./TaskProgress.module.css";

const labels = { completed: "已完成", in_progress: "进行中", pending: "待处理" };

export function TaskProgress({ messages }: { messages: Message[] }) {
  const items = useMemo(() => taskProgress(messages), [messages]);
  const active = items.some((task) => task.status !== "completed");
  const [open, setOpen] = useState(active);
  useEffect(() => {
    if (active) setOpen(true);
  }, [active]);
  if (!items.length) return null;
  const done = items.filter((task) => task.status === "completed").length;
  const current = items.find((task) => task.status === "in_progress");
  const next = current?.active || current?.subject;
  return (
    <details className={styles.panel} open={open} onToggle={(event) => setOpen(event.currentTarget.open)}>
      <summary>
        <span>
          任务进度 {done}/{items.length}
        </span>
        <progress aria-label="已完成任务" value={done} max={items.length} />
        <span>{next || (done === items.length ? "全部完成" : "待处理")}</span>
      </summary>
      <ul className="scrollbar-subtle" aria-label="任务列表">
        {items.map((item) => (
          <li key={item.id} data-state={item.status}>
            <span>{labels[item.status]}</span>
            <span>{item.subject}</span>
          </li>
        ))}
      </ul>
    </details>
  );
}
