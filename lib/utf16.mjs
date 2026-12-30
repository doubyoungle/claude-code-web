/**
 * Slice by absolute UTF-16 code-unit offsets, dropping split surrogate pairs
 * at either edge. A negative start means the requested window exceeds the text.
 * @param {string} text
 * @param {number} start
 * @param {number} [end]
 */
export function sliceUtf16(text, start, end = text.length) {
  let from = Math.max(0, start);
  const first = text.charCodeAt(from);
  if (first >= 0xdc00 && first <= 0xdfff) from++;
  if (end < text.length) {
    const last = text.charCodeAt(end - 1);
    if (last >= 0xd800 && last <= 0xdbff) end--;
  }
  return text.slice(from, end);
}
