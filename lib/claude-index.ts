import { foldSearchText } from "./search-text";
import { createHash, randomUUID } from "node:crypto";
import { homedir } from "node:os";
import { join } from "node:path";
import { mkdir, readFile, rename, writeFile, unlink } from "node:fs/promises";

// Only persist membership filters, never a second copy of messages or tool results.
// False positives are checked against the native transcript before displaying a hit.
function grams(text: string, visit: (position: number) => boolean, mask: number) {
  const s = foldSearchText(text);
  for (let i = 0; i < s.length; i++) {
    let n = s.charCodeAt(i);
    for (let j = i; j < Math.min(i + 3, s.length); j++) {
      if (j > i) n = Math.imul(n, 65599) + s.charCodeAt(j);
      const h = Math.imul(n ^ (n >>> 16), 0x9e3779b1);
      if (!visit((h ^ (h >>> 16)) & mask)) return false;
    }
  }
  return true;
}
export function makeFilter(units: { text: string }[]) {
  let bytes = 512;
  const length = units.reduce((a, b) => a + b.text.length, 0);
  while (bytes < length && bytes < 65536) bytes *= 2;
  const bits = Buffer.alloc(bytes);
  for (const { text } of units)
    grams(
      text,
      (p) => {
        bits[p >>> 3] |= 1 << (p & 7);
        return true;
      },
      bytes * 8 - 1,
    );
  return bits;
}
export function mayMatch(bits: Buffer, terms: string[]) {
  return terms.every((t) => grams(t, (p) => !!(bits[p >>> 3] & (1 << (p & 7))), bits.length * 8 - 1));
}
const digest = (s: string | Buffer) => createHash("sha256").update(s).digest("hex");
export function searchIndex() {
  const root = join(homedir(), ".claude-web", "search-v1");
  const file = (id: string) => join(root, digest(id) + ".idx");
  return {
    async read(id: string, version: string) {
      try {
        const data = await readFile(file(id));
        // Include a one-byte truncation flag in the checksummed payload.
        // Even a negative filter result may have omitted part of a session.
        const payload = data.subarray(128);
        const bits = payload.subarray(1);
        if (
          (payload[0] === 0 || payload[0] === 1) &&
          bits.length >= 512 &&
          bits.length <= 65536 &&
          !(bits.length & (bits.length - 1)) &&
          data.toString("ascii", 0, 128) === digest(version) + digest(payload)
        )
          return { bits, truncated: payload[0] === 1 };
      } catch {
        /* absent or unreadable index falls back to SDK */
      }
    },
    async put(id: string, version: string, bits: Buffer, truncated: boolean) {
      const target = file(id),
        tmp = target + "." + randomUUID();
      try {
        await mkdir(root, { mode: 0o700, recursive: true });
        const payload = Buffer.concat([Buffer.from([truncated ? 1 : 0]), bits]);
        await writeFile(tmp, Buffer.concat([Buffer.from(digest(version) + digest(payload)), payload]), {
          mode: 0o600,
          flag: "wx",
        });
        await rename(tmp, target);
      } catch {
        await unlink(tmp).catch(() => {});
      }
    },
    async remove(id: string) {
      await unlink(file(id)).catch(() => {});
    },
  };
}
