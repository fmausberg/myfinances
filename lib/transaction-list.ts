import "server-only";
import { Prisma } from "@/generated/prisma/client";
import { prisma } from "@/lib/prisma";
import { parseFilterAmount, type TransactionFilters } from "@/lib/transaction-filters";

const escapeLike = (value: string) => value.replace(/[\\%_]/g, "\\$&");

/**
 * All transactions of one owned bucket with their running balance, then filtered.
 * The balance is computed over the whole bucket before filtering, so a row always
 * shows the real balance after that booking. Ordering matches the list: newest
 * first, and within a day the balance adjustment (last enum value) before the rest.
 * The adjustment is an end-of-day booking dated at midnight, so days are compared
 * as days and only then by time, keeping it after imported bookings with a time.
 */
function filteredTransactions(ownerId: string, bucketId: string, filters: TransactionFilters) {
  const conditions: Prisma.Sql[] = [];
  if (filters.from) conditions.push(Prisma.sql`t."occurredAt" >= ${new Date(filters.from + "T00:00:00Z")}`);
  if (filters.to) conditions.push(Prisma.sql`t."occurredAt" < ${new Date(new Date(filters.to + "T00:00:00Z").getTime() + 86_400_000)}`);
  if (filters.partner) conditions.push(Prisma.sql`t."counterpartyName" ILIKE ${"%" + escapeLike(filters.partner) + "%"}`);
  if (filters.q) conditions.push(Prisma.sql`t."description" ILIKE ${"%" + escapeLike(filters.q) + "%"}`);
  const min = parseFilterAmount(filters.min), max = parseFilterAmount(filters.max);
  if (min) conditions.push(Prisma.sql`t."amount" >= ${min}::numeric`);
  if (max) conditions.push(Prisma.sql`t."amount" <= ${max}::numeric`);
  if (filters.status.length) {
    // Same rule as isJournalBalanced: booked once there are counter lines and Soll equals Haben.
    const states = filters.status.map((status) => status === "none" ? Prisma.sql`j."id" IS NULL`
      : status === "open" ? Prisma.sql`(j."id" IS NOT NULL AND NOT j."balanced")`
      : Prisma.sql`(j."id" IS NOT NULL AND j."balanced")`);
    conditions.push(Prisma.sql`(${Prisma.join(states, " OR ")})`);
  }
  const journal = filters.status.length ? Prisma.sql`
    LEFT JOIN LATERAL (
      SELECT jr."id", coalesce(bool_or(NOT l."isTransactionLine") AND sum(l."amount") = 0, false) AS "balanced"
      FROM "Journal" AS jr LEFT JOIN "JournalLine" AS l ON l."journalId" = jr."id"
      WHERE jr."transactionId" = t."id" GROUP BY jr."id"
    ) AS j ON true` : Prisma.empty;
  const where = conditions.length ? Prisma.sql`WHERE ${Prisma.join(conditions, " AND ")}` : Prisma.empty;
  return Prisma.sql`
    SELECT t."id", t."amount", t."balanceAfter", t."occurredAt", t."source", t."number" FROM (
      SELECT tx."id", tx."amount", tx."occurredAt", tx."source", tx."number", tx."counterpartyName", tx."description",
        sum(tx."amount") OVER (ORDER BY date_trunc('day', tx."occurredAt"), tx."source", tx."occurredAt", tx."number" ROWS UNBOUNDED PRECEDING) AS "balanceAfter"
      FROM "Transaction" AS tx JOIN "Bucket" AS b ON b."id" = tx."bucketId"
      WHERE tx."bucketId" = ${bucketId} AND b."ownerId" = ${ownerId}
    ) AS t ${journal} ${where}`;
}

/** Number and sum of the transactions matching the filters. */
export async function summarizeTransactions(ownerId: string, bucketId: string, filters: TransactionFilters) {
  const [row] = await prisma.$queryRaw<{ count: number; sum: string | null }[]>`
    SELECT count(*)::int AS "count", sum(f."amount")::text AS "sum" FROM (${filteredTransactions(ownerId, bucketId, filters)}) AS f`;
  return { count: row?.count ?? 0, sum: Number(row?.sum ?? 0) };
}

/** One page of matching transaction ids, newest first, with the bucket balance after each. */
export function pageTransactions(ownerId: string, bucketId: string, filters: TransactionFilters, page: number, size: number) {
  return prisma.$queryRaw<{ id: string; balanceAfter: string }[]>`
    SELECT f."id", f."balanceAfter"::text AS "balanceAfter" FROM (${filteredTransactions(ownerId, bucketId, filters)}) AS f
    ORDER BY date_trunc('day', f."occurredAt") DESC, f."source" DESC, f."occurredAt" DESC, f."number" DESC
    LIMIT ${size} OFFSET ${(page - 1) * size}`;
}
