"use client";

import { createContext, useContext, useState, type ComponentProps, type ReactNode } from "react";
import type { ExtraProps } from "react-markdown";
import { getFileApiUrl } from "@/hooks/useFileWatch";
import { useI18n } from "@/hooks/useI18n";
import {
  isHomeFileHref,
  resolveLocalFileHref,
  resolveLocalFileLink,
  shouldOpenLocalFileInApp,
  type OpenMarkdownFile,
} from "@/lib/file-links";
import { isAudioPath, isVideoPath } from "@/lib/file-types";
import { isFilePathWithin } from "@/lib/file-paths";
import { isExternalMarkdownHref, jumpToMarkdownFragment, markdownAppUrlTransform } from "@/lib/markdown";
import { ImagePreview } from "./ImagePreview";

// A location supplied by the local catalog, independent of the session cwd.
export const MarkdownHomeContext = createContext<string | undefined>(undefined);
export const MarkdownRootContext = createContext<readonly string[] | undefined>(undefined);
export const MarkdownLinkContext = createContext(false);

interface FileBase {
  baseDir?: string;
  relativeRoot?: string;
}

function UnresolvedFile({ href, children }: { href: string; children: ReactNode }) {
  const { t } = useI18n();
  const homePath = isHomeFileHref(href);
  return (
    <span title={href}>
      {children} <small>({t(homePath ? "files.homeUnavailable" : "files.pathUnavailable")})</small>
    </span>
  );
}

export function MarkdownFileLink({
  href, children, baseDir, relativeRoot, onOpenFile, ...props
}: ComponentProps<"a"> & ExtraProps & FileBase & {
  onOpenFile?: OpenMarkdownFile;
}) {
  const home = useContext(MarkdownHomeContext);
  delete props.node;
  if (!href) return <span>{children}</span>;
  if (href.startsWith("#")) {
    return <a href={href} {...props} onClick={jumpToMarkdownFragment}>{children}</a>;
  }
  if (isExternalMarkdownHref(href) && markdownAppUrlTransform(href)) {
    return <a href={href} {...props} target="_blank" rel="noopener noreferrer">{children}</a>;
  }
  const file = resolveLocalFileLink(href, baseDir, relativeRoot, home);
  if (!file || !onOpenFile) return <UnresolvedFile href={href}>{children}</UnresolvedFile>;
  return (
    <a
      href={href}
      {...props}
      onClick={(event) => {
        if (!shouldOpenLocalFileInApp(event)) return;
        event.preventDefault();
        onOpenFile(file.path, file.target);
      }}
    >
      {children}
    </a>
  );
}

export function MarkdownImage({
  src, alt, baseDir, relativeRoot, sourceSessionId, chat, ...props
}: ComponentProps<"img"> & ExtraProps & FileBase & {
  sourceSessionId?: string | null;
  chat?: boolean;
}) {
  const home = useContext(MarkdownHomeContext);
  delete props.node;
  if (typeof src !== "string" || !src) return <span>{alt}</span>;
  const filePath = resolveLocalFileHref(src, baseDir, relativeRoot, home);
  // Never fall back to a request relative to the workbench, including /api/.
  if (!filePath && !/^(?:https?:)?\/\/[^/\\]/i.test(src)) {
    return <UnresolvedFile href={src}>{alt}</UnresolvedFile>;
  }
  const url = filePath ? getFileApiUrl(filePath, "read", sourceSessionId) : src;
  return (
    <MarkdownMedia
      key={url}
      {...props}
      alt={alt}
      src={src}
      url={url}
      filePath={filePath}
      chat={chat}
    />
  );
}

function MarkdownMedia({
  url, src, alt, filePath, chat, ...props
}: Omit<ComponentProps<"img">, "src"> & {
  url: string;
  src: string;
  filePath: string | null;
  chat?: boolean;
}) {
  const insideLink = useContext(MarkdownLinkContext);
  const roots = useContext(MarkdownRootContext);
  const { t } = useI18n();
  const validated = !!filePath && !!roots?.some((root) => isFilePathWithin(filePath, root));
  // A pending request can report a refusal *after* the user opens the
  // project. Remember when it began, instead of attributing that refusal
  // to the newly validated root. Never restart working audio or video.
  const [startedValidated] = useState(validated);
  const [failed, setFailed] = useState<"initial" | "retry">();
  const retry = failed === "initial" && !startedValidated && validated;
  if (failed && !retry) {
    return <span title={src}>{alt} <small>({t("files.mediaUnavailable")})</small></span>;
  }
  const mediaSrc = retry ? url + "&v=retry" : url;
  const onError = () => setFailed(retry ? "retry" : "initial");
  const mediaPath = filePath ?? src.split(/[?#]/, 1)[0];
  const label = alt?.trim() ? alt : undefined;
  // Chat also accepts Markdown images naming a generated audio or video clip.
  if (chat && isAudioPath(mediaPath)) {
    return <audio controls preload="metadata" src={mediaSrc} aria-label={label} onError={onError} />;
  }
  if (chat && isVideoPath(mediaPath)) {
    return <video controls playsInline preload="metadata" src={mediaSrc} aria-label={label} onError={onError} />;
  }
  // eslint-disable-next-line @next/next/no-img-element
  const image = <img src={mediaSrc} alt={alt ?? ""} loading="lazy" {...props} onError={onError} />;
  if (!chat || insideLink) return image;
  return (
    <ImagePreview src={mediaSrc} alt={alt ?? ""} className="markdown-image">
      {image}
    </ImagePreview>
  );
}
