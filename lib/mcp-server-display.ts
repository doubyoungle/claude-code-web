// Display helpers for paths and commands. Client-safe: no Node imports.
const HIDDEN_CHARACTERS =
  "\\p{Cc}\\p{Cf}\\p{Zl}\\p{Zp}\\u00A0\\u1680\\u2000-\\u200A\\u202F\\u205F\\u3000" +
  "\\uFE00-\\uFE0F\\u{E0100}-\\u{E01EF}\\u115F\\u1160\\u3164\\uFFA0\\u2800";
const HIDDEN_CHARACTER = new RegExp("[" + HIDDEN_CHARACTERS + "]", "gu");
const HAS_HIDDEN_CHARACTER = new RegExp("[" + HIDDEN_CHARACTERS + "]", "u");

export function hasHiddenCharacters(text: string): boolean {
  return HAS_HIDDEN_CHARACTER.test(text);
}

export function revealHiddenCharacters(text: string): string {
  return text.replace(HIDDEN_CHARACTER, (character) => {
    const code = character.codePointAt(0) ?? 0;
    return "\\u{" + code.toString(16).toUpperCase().padStart(4, "0") + "}";
  });
}
