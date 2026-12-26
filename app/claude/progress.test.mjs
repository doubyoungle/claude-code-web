import test from "node:test";
import assert from "node:assert/strict";
import { taskProgress } from "./progress.ts";

const step = (name, input, output = "", status = "done") => ({
  tool: { id: name + "-" + Math.random(), name, input, output, status },
});

test("task IDs come from results, denied updates are ignored and deletions remove rows", () => {
  const history = [
    step("TaskCreate", { subject: "A" }, "Task #37 created successfully: A"),
    step("TaskUpdate", { taskId: "37", status: "in_progress" }, "Updated task #37 status"),
    step("TaskUpdate", { taskId: "37", status: "completed" }, "Updated task #37 status", "denied"),
  ];
  assert.deepEqual(taskProgress(history), [{ id: "37", subject: "A", active: "", status: "in_progress" }]);
  assert.deepEqual(
    taskProgress([
      ...history,
      step("TaskUpdate", { taskId: "37", status: "deleted" }, "Updated task #37 status"),
    ]),
    [],
  );
});

test("failed TaskCreate and TaskUpdate results never advance task state", () => {
  const history = [
    step("TaskCreate", { subject: "A" }, "Failed to create task"),
    step("TaskCreate", { subject: "Build" }, "Task #1 created successfully: Build"),
    step("TaskUpdate", { taskId: "1", status: "completed" }, "Failed to update task #1"),
    step(
      "TaskUpdate",
      { taskId: "1", subject: "Changed" },
      JSON.stringify({ success: false, error: "denied" }),
    ),
    step("TaskUpdate", { taskId: "1", status: "in_progress" }, "Updated task #1 status"),
  ];
  assert.deepEqual(taskProgress(history), [{ id: "1", subject: "Build", active: "", status: "in_progress" }]);
});

test("TodoWrite replaces old items and TaskList restores numbered tasks", () => {
  const history = [
    step("TodoWrite", { todos: [{ content: "old", status: "pending", activeForm: "old" }] }),
    step("TodoWrite", { todos: [{ content: "B", status: "completed", activeForm: "B" }] }),
    step("TaskList", {}, "#8 [pending] A"),
  ];
  assert.deepEqual(
    taskProgress(history).map((task) => task.subject),
    ["A", "B"],
  );
  assert.deepEqual(
    taskProgress([...history, step("TaskList", {}, "No tasks found.")]).map((task) => task.id),
    ["todo-0"],
  );
});

test("a reused task ID starts a new task list and removes old rows", () => {
  const history = [
    step("TaskCreate", { subject: "First" }, "Task #1 created successfully: First"),
    step("TaskCreate", { subject: "Second" }, "Task #2 created successfully: Second"),
    step("TaskCreate", { subject: "New list" }, "Task #1 created successfully: New list"),
  ];
  assert.deepEqual(taskProgress(history), [{ id: "1", subject: "New list", active: "", status: "pending" }]);
});

test("TaskList and TaskGet accept structured JSON and alternate list output", () => {
  const history = [
    step("TaskCreate", { subject: "Old" }, "Task #1 created successfully: Old"),
    step(
      "TaskList",
      {},
      JSON.stringify({ tasks: [{ id: "7", subject: "JSON task", status: "in_progress" }] }),
    ),
    step(
      "TaskGet",
      { taskId: "7" },
      JSON.stringify({ task: { id: "7", subject: "Updated JSON task", status: "completed" } }),
    ),
  ];
  assert.deepEqual(taskProgress(history), [
    { id: "7", subject: "Updated JSON task", active: "", status: "completed" },
  ]);
});

test("plain TaskList and TaskGet text formats refresh existing state", () => {
  const created = step("TaskCreate", { subject: "Raw task" }, "Task #4 created successfully: Raw task");
  assert.deepEqual(taskProgress([created, step("TaskList", {}, "4. (completed) Raw task finished")]), [
    { id: "4", subject: "Raw task finished", active: "", status: "completed" },
  ]);
  assert.deepEqual(
    taskProgress([
      created,
      step("TaskGet", { taskId: "4" }, "Task #4: Refreshed title\nStatus: in_progress\nDescription: details"),
    ]),
    [{ id: "4", subject: "Refreshed title", active: "", status: "in_progress" }],
  );
  assert.deepEqual(
    taskProgress([created, step("TaskGet", { taskId: "4" }, JSON.stringify({ task: null }))]),
    [],
  );
});
