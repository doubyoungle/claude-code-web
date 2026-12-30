import assert from "node:assert/strict";
import test from "node:test";
import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import ReactMarkdown from "react-markdown";
import { createJiti } from "jiti";

// Resolve the provider exactly as its consumers do. A manual alias mixed
// with relative imports can create two React contexts on Windows.
const jiti = createJiti(import.meta.url, {
  tsconfigPaths: true,
  fsCache: false,
  jsx: { runtime: "automatic" },
});
const { resolveLocalFileHref, resolveLocalFilePath } = await jiti.import("@/lib/file-links");
const { markdownPreviewRemarkPlugins, markdownPreviewRehypePlugins, markdownUrlTransform } =
  await jiti.import("@/lib/markdown");
const { MarkdownHomeContext, MarkdownFileLink, MarkdownImage } = await jiti.import("../../components/MarkdownFiles.tsx");
const { MarkdownBody } = await jiti.import("../../components/MarkdownBody.tsx");
const { I18nProvider } = await jiti.import("@/hooks/useI18n");

test("home expansion needs an explicit absolute home, never a match inside the cwd", () => {
  for (const cwd of ["/Users/other/repo", "/home/me/repo", "/srv/app", "C:\\Users\\other", undefined]) {
    for (const home of [undefined, "", "relative"]) {
      for (const path of ["~", "~/a.md", "~\\folder\\b.png"]) {
        assert.equal(resolveLocalFileHref(path, cwd, cwd, home), null);
        assert.equal(resolveLocalFilePath(path, cwd, home), null);
      }
    }
  }
  assert.equal(resolveLocalFilePath("~", "/tmp", "/root"), "/root");
  assert.equal(resolveLocalFilePath("~/a%23.md#L3", "/tmp", "/home/me"), "/home/me/a%23.md#L3");
  assert.equal(resolveLocalFileHref("~/a%23.md#L3", "/tmp", "/tmp", "/home/me"), "/home/me/a#.md");
  assert.equal(resolveLocalFilePath("~\\a.md", "D:/repo", "\\\\host\\share\\user"), "//host/share/user/a.md");
  assert.equal(resolveLocalFileHref("~/b.png", "D:/repo", "D:/repo", "//host/share/me"), "//host/share/me/b.png");
  assert.equal(resolveLocalFileHref("../img.png", "/work/docs", "/work", "/home/me"), "/work/img.png");
  assert.equal(resolveLocalFileHref("../../img.png", "/work/docs", "/work", "/home/me"), null);
});

function render(source, home, preview) {
  const onOpenFile = () => {};
  const base = { baseDir: "/repo/docs", relativeRoot: "/repo" };
  const body = preview
    ? createElement(ReactMarkdown, {
        remarkPlugins: markdownPreviewRemarkPlugins,
        rehypePlugins: markdownPreviewRehypePlugins,
        urlTransform: markdownUrlTransform,
        components: {
          a: (props) => createElement(MarkdownFileLink, { ...props, ...base, onOpenFile }),
          img: (props) => createElement(MarkdownImage, { ...props, ...base, sourceSessionId: "session" }),
        },
      }, source)
    : createElement(MarkdownBody, { cwd: "/repo", onOpenFile }, source);
  return renderToStaticMarkup(createElement(
    I18nProvider, null, createElement(MarkdownHomeContext, { value: home }, body),
  ));
}

for (const preview of [false, true]) {
  test((preview ? "file preview" : "chat") + " uses authorized file APIs and safe navigation fallbacks", () => {
    const html = render(`[file](~/repo/a.md#L8)
![image](~/repo/中文%20%25.png)
[jump](#here)
[external](https://example.org/)
[unsafe](javascript:alert(1))
[outside](../../notes.md)
![unsafe](/api/claude)`, "/home/test", preview);
    assert.match(html, /href="~\/repo\/a.md#L8"/);
    assert.ok(html.includes('src="/api/files/home/test/repo/' + encodeURIComponent("中文 %.png") + "?type=read"));
    assert.equal(html.includes("sessionId=session"), preview);
    assert.match(html, /href="#[^"]*here">jump/);
    assert.match(html, /href="https:\/\/example.org\/" target="_blank" rel="noopener noreferrer"/);
    assert.doesNotMatch(html, /javascript:|href="\.\.|src="\/api\/claude/);
    const unknown = render("[file](~/repo/a.md) ![missing](%7E%2Fimg.png)", undefined, preview);
    assert.match(unknown, /Home directory unavailable/);
    assert.doesNotMatch(unknown, /href=|src=|\/api\/files/);
  });
}
