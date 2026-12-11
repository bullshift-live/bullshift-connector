import { validTranslation, type BilingualText } from "./bilingual-text";

export type DisplayVariant = Partial<BilingualText> & { original: string };

const languages = ["ru","en"] as const;

export function fieldTranslations(original: string, value: unknown): Partial<BilingualText> | undefined {
  if (!value || typeof value !== "object") return;
  const pair: Partial<BilingualText> = {};
  for (const language of languages) {
    const text = (value as Record<string,unknown>)[language];
    if (typeof text === "string" && !text.includes("\0") && text.length <= original.length * 4 + 128 && validTranslation(original,text)) pair[language] = text;
  }
  return pair.ru || pair.en ? pair : undefined;
}

export function displayVariants(originals: string[], raw: unknown): DisplayVariant[] {
  if (!Array.isArray(raw)) return [];
  const known = new Set(originals);
  const found = new Map<string,DisplayVariant>();
  for (const item of raw) {
    if (!item || !known.has(item.original)) continue;
    const pair = fieldTranslations(item.original,item);
    if (pair) found.set(item.original,{original:item.original,...pair,...found.get(item.original)});
  }
  return originals.flatMap(original => found.get(original) ?? []);
}
