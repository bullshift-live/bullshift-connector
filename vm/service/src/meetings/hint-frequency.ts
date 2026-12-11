export const hintFrequencies = ["rare", "normal", "frequent", "on_demand"] as const;
export type HintFrequency = (typeof hintFrequencies)[number];

export function isHintFrequency(value: unknown): value is HintFrequency {
  return hintFrequencies.some(frequency => frequency === value);
}
