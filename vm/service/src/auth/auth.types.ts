import type { Request } from "express";
import type { HintFrequency } from "../meetings/hint-frequency";

export type Principal = {
  userId: string;
  sessionId: string;
  kind: "user" | "device";
  deviceId?: string;
};

export type PrincipalRequest = Request & { auth: Principal };

// Internal verified provider data. Never construct this from unverified client JSON.
export type VerifiedIdentity = {
  provider: "telegram" | "google";
  subject: string;
  name: string;
  email?: string;
  language?: "ru" | "en";
};

export type Preferences = {
  default_meeting_source_ids?: string[];
  time_zone?: string | null;
  language: "ru" | "en";
  hint_frequency: HintFrequency;
  hint_cooldown_seconds: number;
  hint_types: string[];
  retain_transcript: boolean;
};
