import type { PartnerType } from "@/generated/prisma/enums";

/** A partner picked in the UI: an existing one, or one to create on save. */
export type PartnerChoice = { id: string } | { name: string; type: PartnerType } | null;

export type PartnerOption = { id: string; name: string; type: PartnerType };

export const partnerTypeLabels: Record<PartnerType, string> = {
  NATURAL_PERSON: "Person",
  LEGAL_ENTITY: "Unternehmen",
};

const MAX_NAME = 200;

/** Validates a partner choice from a client payload; returns undefined when it is malformed. */
export function readPartnerChoice(input: unknown): PartnerChoice | undefined {
  if (input === null || input === undefined) return null;
  if (typeof input !== "object") return undefined;
  const raw = input as Record<string, unknown>;
  if (typeof raw.id === "string") return raw.id ? { id: raw.id } : undefined;
  const name = typeof raw.name === "string" ? raw.name.trim().slice(0, MAX_NAME) : "";
  if (!name || (raw.type !== "NATURAL_PERSON" && raw.type !== "LEGAL_ENTITY")) return undefined;
  return { name, type: raw.type };
}
