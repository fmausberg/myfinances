import "server-only";
import { PrismaPg } from "@prisma/adapter-pg";
import { Prisma, PrismaClient } from "@/generated/prisma/client";

const globalForPrisma = globalThis as unknown as { prisma?: PrismaClient };
function createPrisma() {
  if (!process.env.DATABASE_URL) throw new Error("DATABASE_URL is required");
  return new PrismaClient({
    adapter: new PrismaPg({ connectionString: process.env.DATABASE_URL }),
  });
}

// In development the client is cached on globalThis across hot reloads. After
// `prisma generate` that cached instance predates the new schema and lacks new
// model delegates, so replace it whenever a current model is missing.
function hasAllModels(client: PrismaClient) {
  return Object.values(Prisma.ModelName).every(
    (name) => (client as unknown as Record<string, unknown>)[name[0].toLowerCase() + name.slice(1)] !== undefined,
  );
}

const cached = globalForPrisma.prisma;
if (cached && !hasAllModels(cached)) void cached.$disconnect().catch(() => {});
export const prisma = cached && hasAllModels(cached) ? cached : createPrisma();
if (process.env.NODE_ENV !== "production") globalForPrisma.prisma = prisma;
