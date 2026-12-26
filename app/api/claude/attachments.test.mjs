import test from "node:test";
import assert from "node:assert/strict";
import { attachmentPrompt, validateAttachments } from "./attachments.ts";
import { Transcript } from "./messages.ts";

const image = {
  name: "a.png",
  mimeType: "image/png",
  data: "iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAwMCAO+/HH8AAAAASUVORK5CYII=",
};
const pdf = {
  name: "b.pdf",
  mimeType: "application/pdf",
  data: Buffer.from("%PDF-1.4\n").toString("base64"),
};
const text = {
  name: "c.js",
  mimeType: "text/plain",
  data: Buffer.from("const 标记 = true").toString("base64"),
};

test("plain input stays a string, multiple attachments roundtrip in one user turn", async () => {
  assert.equal(attachmentPrompt("hello", validateAttachments(undefined)), "hello");
  const files = validateAttachments([image, pdf, text]);
  const input = attachmentPrompt("", files, "session");
  const [turn] = await Array.fromAsync(input);
  assert.equal(turn.session_id, "session");
  assert.deepEqual(
    turn.message.content.map((b) => b.type),
    ["image", "document", "text", "text"],
  );
  const history = new Transcript();
  history.accept("user", turn.message);
  assert.deepEqual(history.messages, [
    { role: "user", text: "请查看所附文件。", attachments: [{ ...image, name: "图片 1" }, pdf, text] },
  ]);
});
test("external URL sources never become previews", () => {
  const history = new Transcript();
  history.accept("user", {
    content: [
      { type: "image", source: { type: "url", url: "https://example.org/a.png" } },
      { type: "text", text: "question" },
    ],
  });
  assert.deepEqual(history.messages, [
    { role: "user", text: "question", attachments: [], attachmentsUnavailable: true },
  ]);
});
test("rejects unsafe names, malformed encodings, MIME mismatches and oversized files", () => {
  for (const bad of [
    { ...image, name: "../a" },
    { ...text, data: "%" },
    { ...pdf, mimeType: "image/png" },
    { ...text, data: Buffer.alloc(524289, 65).toString("base64") },
  ]) {
    assert.throws(() => validateAttachments([bad]));
  }
  assert.throws(() => validateAttachments(Array(11).fill(image)));
  const large = { ...pdf, data: Buffer.from("%PDF-" + ".".repeat(5242880)).toString("base64") };
  assert.throws(() => validateAttachments([large, large]));
});
