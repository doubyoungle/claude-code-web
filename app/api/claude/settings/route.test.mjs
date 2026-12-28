import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { chmod, mkdtemp, mkdir, readFile, rm, stat, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test from "node:test";
import { createJiti } from "jiti";

const home = await mkdtemp(join(tmpdir(), "claude-settings-route-"));
const previousHome = process.env.HOME;
const previousProfile = process.env.USERPROFILE;
const previousConfig = process.env.CLAUDE_CONFIG_DIR;
process.env.HOME = home;
process.env.USERPROFILE = home;
delete process.env.CLAUDE_CONFIG_DIR;
const file = join(home, ".claude", "settings.json");
const jiti = createJiti(import.meta.url, { alias: { "@": process.cwd() }, interopDefault: true });
const { GET, POST } = await jiti.import("./route.ts");
const { SECRET_MASK, isSensitiveKey, redactClaudeSettings } = await jiti.import("@/lib/claude-settings");
const baseHeaders = { host: "localhost:30142", "x-claude-web": "1" };
const url = "http://localhost:30142/api/claude/settings";
const sha = (value) => createHash("sha256").update(value).digest("hex");

async function getRoute(headers = baseHeaders) {
  return GET(new Request(url, { headers }));
}
async function postRoute(body, headers = baseHeaders) {
  return POST(
    new Request(url, {
      method: "POST",
      headers: { ...headers, "content-type": "application/json" },
      body: typeof body === "string" ? body : JSON.stringify(body),
    }),
  );
}
async function writeFixture(value) {
  await mkdir(join(home, ".claude"), { recursive: true });
  const text = typeof value === "string" ? value : JSON.stringify(value, null, 2);
  await writeFile(file, text);
  return { text, raw: typeof value === "string" ? value : structuredClone(value), revision: sha(text) };
}
async function rawSettings() {
  return JSON.parse(await readFile(file, "utf8"));
}
test.after(async () => {
  if (previousHome === undefined) delete process.env.HOME;
  else process.env.HOME = previousHome;
  if (previousProfile === undefined) delete process.env.USERPROFILE;
  else process.env.USERPROFILE = previousProfile;
  if (previousConfig === undefined) delete process.env.CLAUDE_CONFIG_DIR;
  else process.env.CLAUDE_CONFIG_DIR = previousConfig;
  await rm(home, { recursive: true, force: true });
});
test.beforeEach(async () => {
  await rm(join(home, ".claude"), { recursive: true, force: true });
});

test("redaction recursively masks secrets and never returns their raw values", async () => {
  const secretValues = [
    "super-secret-token-42",
    "api-key-8675",
    "Bearer header-secret",
    "header-key-2",
    "nested-cookie-value",
  ];
  await writeFixture({
    env: {
      ANTHROPIC_AUTH_TOKEN: secretValues[0],
      ANTHROPIC_API_KEY: secretValues[1],
      ANTHROPIC_BASE_URL: "https://gateway.invalid",
      CLAUDE_CODE_EFFORT_LEVEL: "high",
    },
    model: "sonnet",
    effortLevel: "high",
    unknownFeature: { nested: "keep-me" },
    apiKeyHelper: "/usr/local/bin/get-key",
    permissions: { allow: ["Read"], defaultMode: "default", additionalDirectories: ["/tmp/project"] },
    mcpServers: {
      docs: {
        command: "docs-server",
        headers: { Authorization: secretValues[2], "X-API-Key": secretValues[3], Cookie: secretValues[4] },
      },
    },
  });
  const response = await getRoute();
  assert.equal(response.status, 200);
  const text = await response.text();
  for (const secret of secretValues) assert.equal(text.includes(secret), false, "GET leaked a secret value");
  const view = JSON.parse(text);
  assert.equal(view.exists, true);
  assert.equal(view.settings.env.ANTHROPIC_AUTH_TOKEN, SECRET_MASK);
  assert.equal(view.settings.env.ANTHROPIC_API_KEY, SECRET_MASK);
  assert.equal(view.settings.env.ANTHROPIC_BASE_URL, "https://gateway.invalid");
  assert.equal(view.settings.mcpServers.docs.headers.Authorization, SECRET_MASK);
  assert.equal(view.settings.mcpServers.docs.headers["X-API-Key"], SECRET_MASK);
  assert.equal(view.settings.mcpServers.docs.headers.Cookie, SECRET_MASK);
  assert.equal(view.settings.apiKeyHelper, "/usr/local/bin/get-key");
  assert.ok(view.secretFields.includes("env.ANTHROPIC_AUTH_TOKEN"));
  assert.ok(view.secretFields.includes("mcpServers.docs.headers.Authorization"));
  assert.ok(!view.secretFields.includes("env.ANTHROPIC_BASE_URL"));
  assert.equal(isSensitiveKey("apiKeyHelper"), false);
  assert.equal(isSensitiveKey("Authorization"), true);
  assert.deepEqual(redactClaudeSettings({ password: "x" }).secretFields, ["password"]);
});

test("GET reports a missing file and creates it only when saved", async () => {
  const response = await getRoute();
  assert.equal(response.status, 200);
  const view = await response.json();
  assert.equal(view.exists, false);
  assert.deepEqual(view.settings, {});
  assert.equal(view.revision, sha(""));
  assert.equal(requestAllowed(view), true);

  const saved = await postRoute({ settings: { model: "sonnet" }, expectedRevision: view.revision });
  assert.equal(saved.status, 200);
  const body = await saved.json();
  assert.equal(body.exists, true);
  assert.equal(body.settings.model, "sonnet");
  assert.deepEqual(await rawSettings(), { model: "sonnet" });
});

function requestAllowed(view) {
  return view.displayPath === "~/.claude/settings.json" && typeof view.path === "string";
}

test("saving preserves masked credentials and unknown fields while applying intentional edits", async () => {
  const fixture = await writeFixture({
    env: {
      ANTHROPIC_AUTH_TOKEN: "old-secret-value",
      ANTHROPIC_API_KEY: "old-api-key",
      ANTHROPIC_BASE_URL: "https://old.invalid",
    },
    model: "sonnet",
    effortLevel: "high",
    customSection: { keep: true, nested: [1, 2, 3] },
    permissions: { allow: ["Read"], defaultMode: "default" },
  });
  const view = await (await getRoute()).json();
  const edited = structuredClone(view.settings);
  edited.model = "opus";
  edited.effortLevel = "xhigh";
  edited.customSection.nested.push(4);
  edited.permissions.allow.push("Glob");
  edited.permissions.defaultMode = "acceptEdits";
  edited.env.ANTHROPIC_BASE_URL = "https://new.invalid";
  edited.env.NEW_SERVICE_TOKEN = "brand-new-secret";
  const response = await postRoute({ settings: edited, expectedRevision: view.revision });
  assert.equal(response.status, 200);
  const responseText = await response.text();
  for (const secret of ["old-secret-value", "old-api-key", "brand-new-secret"]) {
    assert.equal(responseText.includes(secret), false, "POST response leaked a secret value");
  }
  const savedView = JSON.parse(responseText);
  assert.equal(savedView.settings.env.ANTHROPIC_AUTH_TOKEN, SECRET_MASK);
  assert.equal(savedView.settings.env.NEW_SERVICE_TOKEN, SECRET_MASK);
  assert.ok(savedView.secretFields.includes("env.NEW_SERVICE_TOKEN"));
  const raw = await rawSettings();
  assert.equal(raw.env.ANTHROPIC_AUTH_TOKEN, "old-secret-value");
  assert.equal(raw.env.ANTHROPIC_API_KEY, "old-api-key");
  assert.equal(raw.env.ANTHROPIC_BASE_URL, "https://new.invalid");
  assert.equal(raw.env.NEW_SERVICE_TOKEN, "brand-new-secret");
  assert.equal(raw.model, "opus");
  assert.equal(raw.effortLevel, "xhigh");
  assert.deepEqual(raw.customSection, { keep: true, nested: [1, 2, 3, 4] });
  assert.deepEqual(raw.permissions, { allow: ["Read", "Glob"], defaultMode: "acceptEdits" });
  assert.notEqual(sha(await readFile(file, "utf8")), fixture.revision);
  assert.equal(savedView.revision, sha(await readFile(file, "utf8")));
});

test("a credential can be replaced or removed intentionally", async () => {
  await writeFixture({
    env: { ANTHROPIC_AUTH_TOKEN: "token-before", ANTHROPIC_API_KEY: "key-before", KEEP: "yes" },
    nested: { auth: { token: "nested-before", label: "remove-me" }, plain: "stay" },
    customApiKeyResponses: { approved: ["key-suffix-one", "key-suffix-two"] },
  });
  const view = await (await getRoute()).json();
  const edited = structuredClone(view.settings);
  edited.env.ANTHROPIC_AUTH_TOKEN = "token-after-rotation";
  delete edited.env.ANTHROPIC_API_KEY;
  delete edited.nested.auth;
  const response = await postRoute({ settings: edited, expectedRevision: view.revision });
  assert.equal(response.status, 200);
  const raw = await rawSettings();
  assert.deepEqual(raw.env, { ANTHROPIC_AUTH_TOKEN: "token-after-rotation", KEEP: "yes" });
  assert.deepEqual(raw.nested, { plain: "stay" });
  assert.deepEqual(raw.customApiKeyResponses, { approved: ["key-suffix-one", "key-suffix-two"] });
  const text = await (await getRoute()).text();
  assert.equal(text.includes("token-after-rotation"), false);
  assert.equal(JSON.parse(text).settings.env.ANTHROPIC_AUTH_TOKEN, SECRET_MASK);
});

test("stale revisions are rejected without touching the file", async () => {
  const old = await writeFixture({ model: "sonnet", env: { API_TOKEN: "keep-secret" } });
  const view = await (await getRoute()).json();
  const edited = structuredClone(view.settings);
  edited.model = "opus";
  edited.env.API_TOKEN = "rotated";
  const first = await postRoute({ settings: edited, expectedRevision: view.revision });
  assert.equal(first.status, 200);
  const afterFirst = await readFile(file, "utf8");
  const secondEdited = structuredClone(edited);
  secondEdited.model = "haiku";
  const stale = await postRoute({ settings: secondEdited, expectedRevision: old.revision });
  assert.equal(stale.status, 409);
  assert.match((await stale.json()).error, /重新加载/);
  assert.equal(await readFile(file, "utf8"), afterFirst);
});

test("mask placeholders require an existing secret at that exact path", async () => {
  const fixture = await writeFixture({
    env: { AUTH_TOKEN: "existing" },
    plain: "original",
    customApiKeyResponses: { approved: ["first-suffix", "second-suffix"] },
  });
  const view = await (await getRoute()).json();
  const missing = structuredClone(view.settings);
  missing.env.NEW_TOKEN = SECRET_MASK;
  const rejectedMissing = await postRoute({ settings: missing, expectedRevision: view.revision });
  assert.equal(rejectedMissing.status, 400);
  assert.match((await rejectedMissing.json()).error, /没有可保留的原值/);

  const ordinary = structuredClone(view.settings);
  ordinary.plain = SECRET_MASK;
  const rejectedOrdinary = await postRoute({ settings: ordinary, expectedRevision: view.revision });
  assert.equal(rejectedOrdinary.status, 400);
  assert.match((await rejectedOrdinary.json()).error, /掩码占位符/);

  const arrayMask = structuredClone(view.settings);
  arrayMask.passwords = [SECRET_MASK];
  const rejectedArray = await postRoute({ settings: arrayMask, expectedRevision: view.revision });
  assert.equal(rejectedArray.status, 400);
  const changedArray = structuredClone(view.settings);
  changedArray.customApiKeyResponses = { approved: [SECRET_MASK] };
  const rejectedLength = await postRoute({ settings: changedArray, expectedRevision: view.revision });
  assert.equal(rejectedLength.status, 400);
  assert.match((await rejectedLength.json()).error, /不能改变长度/);
  assert.equal(await readFile(file, "utf8"), fixture.text);
});

test("invalid files, shapes, dangerous keys and oversized payloads return safe errors", async () => {
  await writeFixture('{"env":{"ANTHROPIC_AUTH_TOKEN":"leak-me-invalid-json"');
  const invalid = await getRoute();
  assert.equal(invalid.status, 422);
  const invalidText = await invalid.text();
  assert.equal(invalidText.includes("leak-me-invalid-json"), false);
  assert.match(invalidText, /不是有效的 JSON/);

  const valid = await writeFixture({ model: "sonnet" });
  const validRevision = valid.revision;

  assert.equal((await postRoute({ settings: [], expectedRevision: validRevision })).status, 400);
  assert.equal(
    (await postRoute({ settings: { env: { TOKEN: 12 } }, expectedRevision: validRevision })).status,
    400,
  );
  assert.equal(
    (await postRoute({ settings: { permissions: { allow: [1] } }, expectedRevision: validRevision })).status,
    400,
  );
  assert.equal((await postRoute({ settings: { model: "x" }, expectedRevision: "bad" })).status, 400);
  const proto = await postRoute(
    '{"settings":{"__proto__":{"polluted":true}},"expectedRevision":"' + validRevision + '"}',
  );
  assert.equal(proto.status, 400);
  let deep = "leaf";
  for (let i = 0; i < 50; i++) deep = { nested: deep };
  assert.equal((await postRoute({ settings: deep, expectedRevision: validRevision })).status, 400);
  const large = await postRoute({
    settings: { blob: "x".repeat(1_100_000) },
    expectedRevision: validRevision,
  });
  assert.equal(large.status, 413);
  assert.equal({}.polluted, undefined);
});

test("writes are atomic, preserve file mode, and concurrent saves serialize", async () => {
  const fixture = await writeFixture({ model: "sonnet", env: { AUTH_TOKEN: "secret" } });
  if (process.platform !== "win32") await chmod(file, 0o640);
  const view = await (await getRoute()).json();
  const one = structuredClone(view.settings);
  one.model = "opus";
  const two = structuredClone(view.settings);
  two.model = "haiku";
  const [a, b] = await Promise.all([
    postRoute({ settings: one, expectedRevision: view.revision }),
    postRoute({ settings: two, expectedRevision: view.revision }),
  ]);
  assert.deepEqual([a.status, b.status].sort(), [200, 409]);
  const raw = await rawSettings();
  assert.ok(["opus", "haiku"].includes(raw.model));
  assert.equal(raw.env.AUTH_TOKEN, "secret");
  const text = await readFile(file, "utf8");
  assert.ok(text.endsWith("\n"));
  if (process.platform !== "win32") assert.equal((await stat(file)).mode & 0o777, 0o640);
  assert.notEqual(sha(text), fixture.revision);
});

test("requests require the local Claude Web headers", async () => {
  assert.equal((await getRoute({ host: "example.com", "x-claude-web": "1" })).status, 403);
  assert.equal((await getRoute({ host: "localhost:30142" })).status, 403);
  assert.equal((await getRoute({ ...baseHeaders, origin: "http://evil.example" })).status, 403);
  const response = await postRoute({ settings: {}, expectedRevision: sha("") }, { host: "evil.example" });
  assert.equal(response.status, 403);
});

test("custom env, headers and embedded credentials stay masked across unrelated edits", async () => {
  const original = {
    env: {
      CUSTOM_SERVICE: "hidden-one",
      ANTHROPIC_BASE_URL: "https://user:hidden-two@gateway.invalid",
      ANTHROPIC_MODEL: "sonnet",
    },
    mcpServers: {
      docs: {
        env: { ANTHROPIC_MODEL: "hidden-three" },
        headers: { "X-Client": "hidden-four" },
        args: ["--header", "Bearer hidden-five", "https://example.test/?api_key=hidden-six"],
      },
    },
    hooks: { command: "run --password=hidden-seven" },
  };
  await writeFixture(original);
  const view = await (await getRoute()).json();
  assert.doesNotMatch(JSON.stringify(view), /hidden-/);
  assert.equal(view.settings.env.ANTHROPIC_MODEL, "sonnet");
  view.settings.model = "opus";
  const saved = await postRoute({ settings: view.settings, expectedRevision: view.revision });
  assert.equal(saved.status, 200);
  assert.doesNotMatch(await saved.text(), /hidden-/);
  assert.deepEqual(await rawSettings(), { ...original, model: "opus" });
});
