// Next traces executable imports, so a dependency's LICENSE is often absent.
// Keep notices outside the sealed runtime's module resolution paths.
import { copyFileSync, existsSync, mkdirSync, readdirSync, readFileSync } from "node:fs";
import { dirname, join, relative, resolve } from "node:path";

const resources = resolve(process.argv[2]);
const runtime = join(resources, "runtime", "node_modules");
const packages = new Set(Object.keys(JSON.parse(readFileSync("package.json", "utf8")).dependencies));
for (const file of readdirSync(runtime, { recursive: true, withFileTypes: true })) {
  if (file.isFile() && file.name === "package.json") packages.add(relative(runtime, file.parentPath));
}

let count = 0;
for (const name of packages) {
  const source = join("node_modules", name);
  if (!existsSync(join(source, "package.json"))) continue;
  for (const file of readdirSync(source, { withFileTypes: true })) {
    if (!file.isFile()) continue;
    const notice = /^(?:licen[cs]es?|notice|copying)(?:[.-].*)?$/i.test(file.name);
    const readme = file.name === "README.md" &&
      (name.startsWith("@img/sharp-libvips-") || name === "@anthropic-ai/claude-agent-sdk");
    if (!notice && !readme) continue;
    const target = join(resources, "ThirdPartyNotices", name, file.name);
    mkdirSync(dirname(target), { recursive: true });
    copyFileSync(join(source, file.name), target);
    count++;
  }
}
console.log("Bundled third-party notices:", count);
