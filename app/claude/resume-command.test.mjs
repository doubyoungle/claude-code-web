import assert from "node:assert/strict";
import test from "node:test";
import { createJiti } from "jiti";

const jiti = createJiti(import.meta.url, { alias: { "@": process.cwd() }, interopDefault: true });
const { resumeCommand } = await jiti.import("../../lib/shell-words.ts");
const id = "123e4567-e89b-12d3-a456-426614174000";

test("resume command keeps the POSIX form off Windows", () => {
  assert.equal(
    resumeCommand("/Users/me/My Repo", id, "darwin"),
    `cd -- '/Users/me/My Repo' && claude --resume ${id}`,
  );
  assert.equal(
    resumeCommand("/Users/me/repo", id),
    `cd -- /Users/me/repo && claude --resume ${id}`,
  );
});

test("resume command uses PowerShell-safe quoting and chaining on Windows", () => {
  assert.equal(
    resumeCommand("C:\\Users\\Alice\\My Repo", id, "win32"),
    `Set-Location -LiteralPath 'C:\\Users\\Alice\\My Repo'; claude --resume '${id}'`,
  );
  assert.equal(
    resumeCommand("C:\\Users\\O'Brien\\repo", id, "win32"),
    `Set-Location -LiteralPath 'C:\\Users\\O''Brien\\repo'; claude --resume '${id}'`,
  );
});
