// Both the composer and HTTP endpoint enforce these decoded-byte limits.
export const maxFiles = 10;
export const maxTotal = 10 * 1024 * 1024;
export const maxImage = 5 * 1024 * 1024;
export const maxText = 512 * 1024;
export const images = ["image/jpeg", "image/png", "image/gif", "image/webp"];

/** @param {string} type @param {number} bytes */
export function attachmentLimit(type, bytes) {
  if (!bytes) return "空文件无法发送";
  if (type === "text/plain" && bytes > maxText) return "文本附件不能超过 512 KiB";
  if (images.includes(type) && bytes > maxImage) return "单张图片不能超过 5 MiB";
  if (bytes > maxTotal) return "附件总大小不能超过 10 MiB";
  return "";
}

/** @param {Uint8Array} bytes */
export function attachmentType(bytes) {
  const prefix = (/** @type {number[]} */ values) => values.every((v, i) => bytes[i] === v);
  const tag = String.fromCharCode(...bytes.subarray(0, 12));
  if (prefix([137, 80, 78, 71, 13, 10, 26, 10])) return "image/png";
  if (prefix([255, 216, 255])) return "image/jpeg";
  if (tag.startsWith("GIF87a") || tag.startsWith("GIF89a")) return "image/gif";
  if (tag.startsWith("RIFF") && tag.endsWith("WEBP")) return "image/webp";
  if (tag.startsWith("%PDF-")) return "application/pdf";
  if (bytes.length <= maxText && !bytes.includes(0)) {
    try {
      new TextDecoder("utf-8", { fatal: true }).decode(bytes);
      return "text/plain";
    } catch {
      /* not UTF-8 */
    }
  }
  return null;
}
