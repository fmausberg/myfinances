// Shared by prisma/seed.ts (plain Node) and server actions, so no "server-only"
// import and only relative imports here.
import type { Prisma } from "../generated/prisma/client";
import { bookingAccountTemplates, type TemplateSeed } from "../prisma/seed-data/booking-account-templates";

async function createTree(tx: Prisma.TransactionClient, seeds: TemplateSeed[], parentId: string | null) {
  for (const { children, ...seed } of seeds) {
    const template = await tx.bookingAccountTemplate.create({
      // The app derives the internal code from the name; keep it consistent.
      data: { ...seed, code: seed.name, parentId },
      select: { id: true },
    });
    if (children?.length) {
      await createTree(tx, children.map((child) => ({ ...child, type: seed.type })), template.id);
    }
  }
}

/**
 * Inserts the standard chart of accounts if the template table is empty.
 * Once any template exists (archived ones included), admins own the templates
 * and nothing is changed. Run inside a serializable transaction.
 * Returns whether templates were created.
 */
export async function seedStandardTemplatesIfEmpty(tx: Prisma.TransactionClient): Promise<boolean> {
  if (await tx.bookingAccountTemplate.count()) return false;
  await createTree(tx, bookingAccountTemplates, null);
  return true;
}
