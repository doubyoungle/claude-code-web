/** Shared by the index, matching and presentation on all host locales. */
export function foldSearchText(text: string): string {
  return text.toLowerCase();
}

export function searchTerms(text: string): string[] {
  return [...new Set(foldSearchText(text).trim().split(/\s+/).filter(Boolean))];
}

export function searchHighlightRanges(text: string, query: string): [number, number][] {
  const folded = foldSearchText(text);
  const ranges: [number, number][] = [];
  // Lowercasing can expand a character, for example İ to i and a combining dot.
  const offsets: number[] = [];
  if (folded.length !== text.length) {
    let position = 0;
    for (const char of text) {
      for (let i = 0; i < char.toLowerCase().length; i++) offsets.push(position);
      position += char.length;
    }
    offsets.push(position);
  }
  for (const term of searchTerms(query)) {
    let from = 0;
    for (;;) {
      const start = folded.indexOf(term, from);
      if (start < 0) break;
      const end = start + term.length;
      let originalEnd = end;
      if (offsets.length) {
        let pos = end;
        while (offsets[pos] === offsets[end - 1]) pos++;
        originalEnd = offsets[pos];
      }
      ranges.push([offsets[start] ?? start, originalEnd]);
      from = end;
    }
  }
  ranges.sort((a, b) => a[0] - b[0]);
  const merged: [number, number][] = [];
  for (const range of ranges) {
    const last = merged.at(-1);
    if (last && range[0] <= last[1]) last[1] = Math.max(last[1], range[1]);
    else merged.push(range);
  }
  return merged;
}
