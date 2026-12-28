import assert from "node:assert/strict";
import test from "node:test";
import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import ReactMarkdown from "react-markdown";
import { createJiti } from "jiti";

const jiti = createJiti(import.meta.url, { alias: { "@": process.cwd() } });
const { markdownRemarkPlugins, markdownRehypePlugins, markdownUrlTransform } = await jiti.import("../../lib/markdown.ts");
const { resolveLocalFileLink } = await jiti.import("../../lib/file-links.ts");

// Exercise the same destination parser, sanitizer and click/media resolution as MarkdownBody.
function targets(source, cwd = "D:/project") {
  const links = [];
  function capture({ href, src }) {
    const url = href ?? src;
    links.push(resolveLocalFileLink(url, cwd));
    return null;
  }
  renderToStaticMarkup(createElement(ReactMarkdown, {
    remarkPlugins: markdownRemarkPlugins, rehypePlugins: markdownRehypePlugins,
    urlTransform: markdownUrlTransform, components: { a: capture, img: capture },
  }, source));
  return links;
}

test("ReactMarkdown opens raw UNC links and images on the share, never under the current project", () => {
  assert.deepEqual(targets(String.raw`[file](\\server\share\_folder\a.ts#L42)
![img](<\\server\share\.assets\a b.png>)
[ref][notes]

[notes]: \\server\share\_docs\a.pdf#page=3 "title"`), [
    { path: "//server/share/_folder/a.ts", target: { lines: { start: 42, end: 42 }, page: undefined } },
    { path: "//server/share/.assets/a b.png", target: undefined },
    { path: "//server/share/_docs/a.pdf", target: { page: 3, lines: undefined } },
  ]);
});

test("ReactMarkdown keeps Windows separators before punctuation and preserves URL escapes", () => {
  assert.deepEqual(targets(String.raw`[drive](C:\_src\_file.ts:4-7)
[image](<C:\Docs\(notes)\!demo%23v2.md>)
[encoded](C:%5Csrc%5Creadme.md)
[encoded UNC](%5C%5Cserver%5Cshare%5Ca.md)
[escaped UNC](\\\\server\\share\\a.md)`), [
    { path: "C:/_src/_file.ts", target: { lines: { start: 4, end: 7 }, page: undefined } },
    { path: "C:/Docs/(notes)/!demo#v2.md", target: undefined },
    { path: "C:/src/readme.md", target: undefined },
    { path: "//server/share/a.md", target: undefined },
    { path: "//server/share/a.md", target: undefined },
  ]);
});

test("ordinary Markdown escapes, external URLs and filtered schemes retain their semantics", () => {
  assert.deepEqual(targets(String.raw`[local](./file\_1.md)
[external](https://example.org/file)
[remote](//example.org/file)
[unsafe](javascript:alert(1))
[double](file:///C:/src/%2523.txt)`, "/project"), [
    { path: "/project/file_1.md", target: undefined }, null, null, null,
    { path: "C:/src/%23.txt", target: undefined },
  ]);
});

test("an explicit UNC host survives URL parsing and leading hashes stay in Windows filenames", () => {
  assert.deepEqual(targets(String.raw`[local](\\localhost\share\#notes.md)
![remote](\\主机\share\图.png)
[source](C:\src\#file.ts#L5)`), [
    { path: "//localhost/share/#notes.md", target: undefined },
    { path: "//主机/share/图.png", target: undefined },
    { path: "C:/src/#file.ts", target: { lines: { start: 5, end: 5 }, page: undefined } },
  ]);
});
