export type BilingualText = { ru: string; en: string };

function protectedParts(text: string): string {
  // Keep identifiers intact even when the words around them change position.
  const parts = text.match(/[Hh][Tt][Tt][Pp][Ss]?:\/\/[^\s<>"\]\)]+|[\w.+%-]+@[\w.-]+\.[a-zA-Z]{2,}|@[\w]+|\b[A-Z]{1,12}-[0-9][A-Z0-9-]*\b|[\p{N}]+(?:[.,:/-][\p{N}]+)*/gu) ?? [];
  return JSON.stringify(parts.map(part => part.replace(/[.,!?;:]+$/, "")).sort());
}

export function validTranslation(original: string, candidate: string): boolean {
  return Boolean(candidate.trim()) && !original.includes("\0") && !candidate.includes("\0") && protectedParts(original) === protectedParts(candidate) &&
    original.split("\n").length === candidate.split("\n").length;
}
