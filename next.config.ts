import type { NextConfig } from "next";
import { readFileSync } from "fs";
import { dirname, join } from "path";
import { fileURLToPath } from "url";

const configDir = dirname(fileURLToPath(import.meta.url));
const { version } = JSON.parse(readFileSync(join(configDir, "package.json"), "utf8")) as { version: string };
const gfmAutolinkEmailLoader = join(configDir, "lib/gfm-autolink-email-loader.cjs");

const nextConfig: NextConfig = {
  ...(process.env.CLAUDE_DESKTOP_BUILD === "1" ? { output: "standalone" as const } : {}),
  devIndicators: false,
  outputFileTracingRoot: configDir,
  // Proxy buffers API bodies. Allow 100 MiB multipart uploads plus framing.
  experimental: {
    proxyClientMaxBodySize: "128mb",
    // Desktop resources are sealed on macOS and may be read-only on Windows.
    ...(process.env.CLAUDE_DESKTOP_BUILD === "1" ? { isrFlushToDisk: false } : {}),
  },
  images: { unoptimized: true },
  turbopack: {
    rules: {
      "**/mdast-util-gfm-autolink-literal/lib/index.js": { loaders: [gfmAutolinkEmailLoader] },
    },
  },
  webpack(config) {
    config.module.rules.push({
      test: /[\\/]mdast-util-gfm-autolink-literal[\\/]lib[\\/]index\.js$/,
      loader: gfmAutolinkEmailLoader,
    });
    return config;
  },
  transpilePackages: ["mermaid", "@mermaid-js/parser"],
  serverExternalPackages: ["@anthropic-ai/claude-agent-sdk", "node-pty"],
  env: { NEXT_PUBLIC_APP_VERSION: version },
};

export default nextConfig;
