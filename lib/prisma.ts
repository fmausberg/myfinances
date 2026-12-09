import "server-only";
import { PrismaPg } from "@prisma/adapter-pg";
import { Prisma, PrismaClient } from "@/generated/prisma/client";

const globalForPrisma = globalThis as unknown as { prisma?: PrismaClient; prismaSchema?: string };
function createPrisma() {
  if (!process.env.DATABASE_URL) throw new Error("DATABASE_URL is required");
  return new PrismaClient({
    adapter: new PrismaPg({ connectionString: process.env.DATABASE_URL }),
  });
}

// In development the client is cached on globalThis across hot reloads. After
// `prisma generate` that cached instance predates the new schema and rejects new
// models and fields, so replace it whenever the generated models or fields change.
const schema = JSON.stringify(Object.entries(Prisma)
  .filter(([key]) => key === "ModelName" || key.endsWith("ScalarFieldEnum"))
  .sort(([a], [b]) => a.localeCompare(b)));

const cached = globalForPrisma.prismaSchema === schema ? globalForPrisma.prisma : undefined;
if (globalForPrisma.prisma && !cached) void globalForPrisma.prisma.$disconnect().catch(() => {});
export const prisma = cached ?? createPrisma();
if (process.env.NODE_ENV !== "production") {
  globalForPrisma.prisma = prisma;
  globalForPrisma.prismaSchema = schema;
}
