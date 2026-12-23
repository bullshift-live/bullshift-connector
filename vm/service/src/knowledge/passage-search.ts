const stopWords = new Set("the and for with are you have how what about this that can why our your will это как что для нам вам или есть про какой какие когда если".split(" "));
export const excerptLimit = 700;

export function searchTerms(text: string) {
  const words = text.slice(0, 2400).toLowerCase().match(/[\p{L}\p{N}]+/gu) ?? [];
  return [...new Set(words.filter(word => !stopWords.has(word) && (word.length >= 3 || /\d/.test(word))))].slice(0, 48);
}

export function excerptSlice(text: string, start = 0, length = excerptLimit) {
  let end = start + length;
  const first = text.charCodeAt(start);
  if (first >= 0xdc00 && first <= 0xdfff) start++;
  const last = text.charCodeAt(end - 1);
  if (last >= 0xd800 && last <= 0xdbff) end--;
  return text.slice(start, end).trim();
}

export function excerptAroundMatch(text: string, terms: string[], length = excerptLimit) {
  const lower = text.toLowerCase();
  const matches = terms.map(term => lower.indexOf(term)).filter(at => at >= 0);
  if (!matches.length) return null;
  const start = Math.max(0, Math.min(...matches) - 160);
  return excerptSlice(text, start, length);
}
