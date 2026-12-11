import { BadRequestException } from "@nestjs/common";

export const DEFAULT_HINT_COOLDOWN_SECONDS = 5;

export function isHintCooldownSeconds(value: unknown): value is number {
  return typeof value === "number" && Number.isInteger(value) && value >= 0 && value <= 2_147_483_647;
}

export function hintCooldownSeconds(value: unknown): number {
  if (!isHintCooldownSeconds(value)) {
    throw new BadRequestException("hint_cooldown_seconds must be a whole number between 0 and 2147483647");
  }
  return value;
}
