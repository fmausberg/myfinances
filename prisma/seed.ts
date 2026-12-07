import "dotenv/config";
import { PrismaPg } from "@prisma/adapter-pg";
import { PrismaClient, type Prisma } from "../generated/prisma/client";
import { bookingAccountTemplates, type TemplateSeed } from "./seed-data/booking-account-templates";

// Seeds the standard chart of accounts only into an empty template table.
// Once templates exist (also archived ones), admins own them via
// /admin/booking-account-templates and this seed changes nothing, so it is
// safe to run on every deployment.
async function createTree(tx: Prisma.TransactionClient, seeds: TemplateSeed[], parentId: string | null) {
  for (const { children, ...seed } of seeds) {
    const template = await tx.bookingAccountTemplate.create({
      // The app derives the internal code from the name; keep it consistent.
      data: { ...seed, code: seed.name, parentId },
    });
    if (children?.length) {
      await createTree(tx, children.map((child) => ({ ...child, type: seed.type })), template.id);
    }
  }
}

async function main() {
  if (!process.env.DATABASE_URL) throw new Error("DATABASE_URL is required");
  const prisma = new PrismaClient({ adapter: new PrismaPg({ connectionString: process.env.DATABASE_URL }) });
  try {
    const created = await prisma.$transaction(async (tx) => {
      if (await tx.bookingAccountTemplate.count()) return false;
      await createTree(tx, bookingAccountTemplates, null);
      return true;
    }, { isolationLevel: "Serializable" });
    console.log(created
      ? "Standard chart of accounts seeded."
      : "Booking account templates already exist; seed skipped.");
  } finally {
    await prisma.$disconnect();
  }
}

main().catch((error) => {
  console.error(error);
  process.exit(1);
});
