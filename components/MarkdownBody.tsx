"use client";

import {
  Fragment,
  memo,
  useMemo,
  useState,
  type ReactNode,
} from "react";
import ReactMarkdown, { type Components } from "react-markdown";
import type { Element, Root } from "hast";
import { useI18n } from "@/hooks/useI18n";
import { useLazyMarkdownPlugins } from "@/hooks/useLazyMarkdownPlugins";
import { copyText } from "@/lib/clipboard";
import type { OpenMarkdownFile } from "@/lib/file-links";
import {
  isExternalMarkdownHref,
  markdownAppUrlTransform,
  markdownDocumentRehypePlugins,
  markdownRehypePlugins,
  markdownRemarkPlugins,
  markdownTextLayoutRemarkPlugins,
  markdownUrlTransform,
  markdownUserRemarkPlugins,
  normalizeDisplayMath,
} from "@/lib/markdown";
import { parseFenceBlock, splitMarkdownBlocks } from "@/lib/markdown-blocks";
import { isPlantUmlLang } from "@/lib/plantuml";
import { parseUnifiedPatch } from "@/lib/patch";
import { MarkdownFileLink, MarkdownImage, MarkdownLinkContext } from "./MarkdownFiles";
import { MermaidBlock, CodeBlock, PreviewFrame } from "./MermaidBlock";
import { PlantUmlBlock } from "./PlantUmlBlock";
import { SvgBlock } from "./SvgBlock";
import { SplitPatchView } from "./MessageView";

/** True when the fence really holds a unified patch, not prose tagged as diff. */
function isUnifiedPatch(text: string): boolean {
  return parseUnifiedPatch(text) !== null;
}

interface MarkdownBodyProps {
  children: string;
  className?: string;
  isStreaming?: boolean;
  cwd?: string;
  onOpenFile?: OpenMarkdownFile;
  /** A document reader's own links: relative paths and `#headings` stay in the reader. */
  onNavigateLink?: (href: string) => void;
  /** Text the user typed: every line ending is a line break and raw HTML shows as text, as in Claude Code's terminal UI. */
  keepLineBreaks?: boolean;
  /** An extension's custom message: keepLineBreaks, plus each paragraph line's indent, as in Claude Code's terminal UI. */
  keepTextLayout?: boolean;
}

/**
 * A diff fence drawn as a patch, in a code block's frame: its language and a
 * Copy button for the fence's text, which the columns cannot be selected as.
 */
function PatchFence({ lang, code }: { lang: string; code: string }) {
  const { t } = useI18n();
  const [copied, setCopied] = useState(false);
  const copy = () => {
    copyText(code).then(
      () => {
        setCopied(true);
        setTimeout(() => setCopied(false), 1500);
      },
      () => {},
    );
  };
  return (
    <PreviewFrame
      lang={lang}
      actions={
        <button type="button" onClick={copy} className="markdown-code-action">
          {copied ? t("i18n.copied") : t("i18n.copy")}
        </button>
      }
    >
      <SplitPatchView text={code} noToolHeader />
    </PreviewFrame>
  );
}

/**
 * A display formula with a Copy button for its LaTeX, as code fences have
 * (#1380). The button sits outside KaTeX's scroller, so it stays put while a
 * wide formula scrolls; it shows on hover where there is one (app/globals.css).
 */
function MathDisplay({ source, children }: { source: string; children: ReactNode }) {
  const { t } = useI18n();
  const [copied, setCopied] = useState(false);
  const copy = () => {
    // A refused copy is silent: no "Copied", and the rejection is handled
    // so it never surfaces as an unhandled one (lib/clipboard.ts).
    copyText(source).then(
      () => {
        setCopied(true);
        setTimeout(() => setCopied(false), 1500);
      },
      () => {},
    );
  };
  return (
    <div className="markdown-math-display" dir="ltr">
      {children}
      <button type="button" onClick={copy} className="markdown-code-action markdown-math-copy">
        {copied ? t("i18n.copied") : t("i18n.copy")}
      </button>
    </div>
  );
}

// Each block keeps the browser's first-strong rule (`dir="auto"`, or the CSS
// `unicode-bidi: plaintext` on prose): code, formulas and bare URLs stay LTR
// and, as isolates, never decide the surrounding text's direction.
function markdownDirectionPlugin() {
  return (tree: Root): void => {
    const visit = (parent: Root | Element): void => {
      for (const child of parent.children) {
        if (child.type !== "element") continue;
        const { tagName, properties } = child;
        if (
          tagName === "span" &&
          Array.isArray(properties.className) &&
          properties.className.includes("katex")
        ) {
          properties.dir = "ltr";
          continue;
        }
        visit(child);
        if (properties.dir != null) continue;
        if (tagName === "ol" || tagName === "ul" || tagName === "blockquote" || tagName === "table") {
          properties.dir = "auto";
        } else if (isBareUrlLink(child)) {
          properties.dir = "ltr";
        }
      }
    };
    visit(tree);
  };
}

function isBareUrlLink({ tagName, children }: Element): boolean {
  if (tagName !== "a" || children.length !== 1) return false;
  const label = children[0];
  return label.type === "text" && /^(?:[a-z][a-z0-9+.-]*:\/\/|www\.)\S+$/i.test(label.value);
}

const markdownBidiRehypePlugins = [...(markdownRehypePlugins ?? []), markdownDirectionPlugin];
const markdownBidiDocumentRehypePlugins = [...(markdownDocumentRehypePlugins ?? []), markdownDirectionPlugin];

interface MarkdownBlockProps {
  markdown: string;
  remarkPlugins: typeof markdownRemarkPlugins;
  urlTransform: typeof markdownUrlTransform;
  rehypePlugins: typeof markdownRehypePlugins;
  components: Components;
}

/** One parse; skipped while its text and renderers stay the same. */
const MarkdownBlock = memo(function MarkdownBlock({
  markdown,
  remarkPlugins,
  urlTransform,
  rehypePlugins,
  components,
}: MarkdownBlockProps) {
  const mathPlugins = useLazyMarkdownPlugins(rehypePlugins);
  return (
    <ReactMarkdown
      remarkPlugins={remarkPlugins}
      rehypePlugins={mathPlugins}
      urlTransform={urlTransform}
      components={components}
    >
      {markdown}
    </ReactMarkdown>
  );
});

/**
 * A fenced block: a diagram's block for mermaid, svg and plantuml, a patch view for a diff, else a
 * code block. `fenceStreaming`: the fence may still grow (no closing line yet, or a streaming block
 * that is not the fence alone).
 */
function renderFence(
  lang: string,
  code: string,
  isStreaming: boolean | undefined,
  fenceStreaming = isStreaming,
) {
  if (lang === "mermaid") return <MermaidBlock code={code} isStreaming={fenceStreaming} defaultPreview />;
  if (lang === "svg") return <SvgBlock code={code} isStreaming={fenceStreaming} />;
  if (isPlantUmlLang(lang)) return <PlantUmlBlock code={code} lang={lang} isStreaming={fenceStreaming} />;
  // A unified patch in a reply gets the view an applied edit gets, so an
  // answer can show a diff instead of describing it. A fence the patch
  // parser rejects (prose tagged as diff) stays a code block, and so does one
  // that may still grow, as a diagram keeps its source: a half-written patch
  // would jump between the two views.
  if ((lang === "diff" || lang === "patch") && !fenceStreaming && isUnifiedPatch(code)) {
    return <PatchFence lang={lang} code={code} />;
  }
  return <CodeBlock code={code} lang={lang} isStreaming={isStreaming} />;
}

export const MarkdownBody = memo(function MarkdownBody({
  children,
  className,
  isStreaming,
  cwd,
  onOpenFile,
  onNavigateLink,
  keepLineBreaks,
  keepTextLayout,
}: MarkdownBodyProps) {
  const normalizedMarkdown = useMemo(() => normalizeDisplayMath(children), [children]);
  // A streaming reply grows by a few characters per chunk; parsing all of it
  // each time made a long reply quadratic. Its finished blocks keep their
  // parse and only the last is parsed again. A finished message is one block.
  const blocks = useMemo(
    () => (isStreaming ? splitMarkdownBlocks(normalizedMarkdown) : [normalizedMarkdown]),
    [isStreaming, normalizedMarkdown],
  );
  // Stable renderer identities keep stateful blocks mounted across message hover updates.
  const components = useMemo<Components>(
    () => ({
      code({ className, children, ...props }) {
        const lang = className?.replace("language-", "").toLowerCase() ?? "";
        const raw = String(children);
        const isBlock = className?.includes("language-") || raw.includes("\n");
        if (isBlock) return renderFence(lang, raw.replace(/\n$/, ""), isStreaming);
        return (
          <code className="markdown-inline-code" dir="ltr" {...props}>
            {children}
          </code>
        );
      },
      pre({ children }) {
        return <>{children}</>;
      },
      a({ href, children, ...props }) {
        // `node` is react-markdown metadata, not a DOM attribute.
        delete props.node;
        if (onNavigateLink && href && !isExternalMarkdownHref(href)) {
          // No href: a middle-click or "Open in new tab" would load the path on the app's own URL.
          const navigate = () => onNavigateLink(href);
          return (
            <MarkdownLinkContext.Provider value={true}>
              <a
                {...props}
                role="link"
                tabIndex={0}
                onClick={navigate}
                onKeyDown={(event) => {
                  if (event.key === "Enter") navigate();
                }}
              >
                {children}
              </a>
            </MarkdownLinkContext.Provider>
          );
        }
        return (
          <MarkdownLinkContext.Provider value={true}>
            <MarkdownFileLink href={href} {...props} baseDir={cwd} onOpenFile={onOpenFile}>
              {children}
            </MarkdownFileLink>
          </MarkdownLinkContext.Provider>
        );
      },
      img(props) {
        return <MarkdownImage {...props} baseDir={cwd} chat />;
      },
      ol({ node, start, style, ...props }) {
        // An outside marker wider than the list's start padding is clipped by
        // .markdown-body's overflow-x, so the padding follows the largest number.
        const items =
          node?.children.filter((child) => child.type === "element" && child.tagName === "li").length ?? 0;
        const digits = String(Math.abs((start ?? 1) + Math.max(items, 1) - 1)).length;
        return (
          <ol
            start={start}
            style={{ ...style, ["--ol-marker-digits" as string]: Math.max(digits, 2) }}
            {...props}
          />
        );
      },
      div({ node, children, ...props }) {
        const source = node?.properties?.dataMathSource;
        if (typeof source === "string") return <MathDisplay source={source}>{children}</MathDisplay>;
        return <div {...props}>{children}</div>;
      },
      table({ children, dir }) {
        // Put the direction on the frame so both the scroller and table follow it.
        return (
          <div className="markdown-table-frame" dir={dir}>
            <div className="markdown-table-wrap">
              <table>{children}</table>
            </div>
          </div>
        );
      },
    }),
    [cwd, isStreaming, onOpenFile, onNavigateLink],
  );

  return (
    <div className={["markdown-body", "markdown-bidi", className].filter(Boolean).join(" ")}>
      {blocks.map((block, index) => {
        // While streaming, a block that is only a code fence skips the markdown
        // parser: a long fence grows every chunk, and parsing all of it again
        // each time was most of a streamed reply's work. A closed diagram fence
        // previews straight away while code blocks keep skipping Prism (#433).
        const fence = isStreaming ? parseFenceBlock(block) : null;
        if (fence)
          return <Fragment key={index}>{renderFence(fence.lang, fence.code, true, !fence.closed)}</Fragment>;
        return (
          <MarkdownBlock
            key={index}
            markdown={block}
            remarkPlugins={
              keepTextLayout
                ? markdownTextLayoutRemarkPlugins
                : keepLineBreaks
                  ? markdownUserRemarkPlugins
                  : markdownRemarkPlugins
            }
            urlTransform={onOpenFile ? markdownUrlTransform : markdownAppUrlTransform}
            rehypePlugins={onNavigateLink ? markdownBidiDocumentRehypePlugins : markdownBidiRehypePlugins}
            components={components}
          />
        );
      })}
    </div>
  );
});
