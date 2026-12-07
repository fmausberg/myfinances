import "dotenv/config";
import { PrismaPg } from "@prisma/adapter-pg";
import { PrismaClient } from "../generated/prisma/client";
import { seedStandardTemplatesIfEmpty } from "../lib/standard-chart-of-accounts";

// Seeds the standard chart of accounts only into an empty template table, so it
// is safe to run on every deployment. The booking account initialization in the
// app does the same on demand.
async function main() {
  if (!process.env.DATABASE_URL) throw new Error("DATABASE_URL is required");
  const prisma = new PrismaClient({ adapter: new PrismaPg({ connectionString: process.env.DATABASE_URL }) });
  try {
    const created = await prisma.$transaction(
      (tx) => seedStandardTemplatesIfEmpty(tx),
      { isolationLevel: "Serializable", timeout: 60000 },
    );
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
