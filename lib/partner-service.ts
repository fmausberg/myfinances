import "server-only";
import type { Prisma } from "@/generated/prisma/client";
import type { PartnerChoice } from "@/lib/partner-choice";

/**
 * Turns partner choices into partner ids of the owner, inside the caller's
 * database transaction. New partners are created once per name and type; an
 * existing partner with the same name (case-insensitive) and type is reused.
 * Returns null for an id that is unknown or belongs to someone else.
 */
export async function resolvePartnerChoices(tx: Prisma.TransactionClient, ownerId: string, choices: PartnerChoice[]) {
  const ids = [...new Set(choices.flatMap((choice) => (choice && "id" in choice ? [choice.id] : [])))];
  const owned = new Set(
    ids.length ? (await tx.partner.findMany({ where: { ownerId, id: { in: ids } }, select: { id: true } })).map((partner) => partner.id) : [],
  );
  const created = new Map<string, string>();
  const result: (string | null)[] = [];
  for (const choice of choices) {
    if (!choice) result.push(null);
    else if ("id" in choice) result.push(owned.has(choice.id) ? choice.id : null);
    else {
      const key = `${choice.type}:${choice.name.toLocaleLowerCase("de-DE")}`;
      let id = created.get(key);
      if (!id) {
        const existing = await tx.partner.findFirst({
          where: { ownerId, type: choice.type, name: { equals: choice.name, mode: "insensitive" } },
          orderBy: { number: "asc" },
          select: { id: true },
        });
        id = existing?.id ?? (await tx.partner.create({ data: { ownerId, name: choice.name, type: choice.type }, select: { id: true } })).id;
        created.set(key, id);
      }
      result.push(id);
    }
  }
  return result;
}
