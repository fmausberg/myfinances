import "server-only";
import { prisma } from "@/lib/prisma";
import { toCents } from "@/lib/journal";
import type { BookingAccountType } from "@/generated/prisma/enums";

const DAY_MS = 24 * 60 * 60 * 1000;
export const MAX_YEARS = 10;

export type StatementAccount = { id: string; name: string; parentId: string | null; type: "INCOME" | "EXPENSES"; isArchived: boolean };
/** Booked amount of one account on one day, as shown: income and expenses are both positive in their normal direction. */
export type StatementValue = { accountId: string; day: string; cents: number };

const isoDay = (date: Date) => date.toISOString().slice(0, 10);

function parseDay(raw: unknown) {
  if (typeof raw !== "string" || !/^\d{4}-\d{2}-\d{2}$/.test(raw)) return null;
  const date = new Date(raw + "T00:00:00Z");
  return Number.isNaN(date.getTime()) || isoDay(date) !== raw ? null : date;
}

/** Reads ?from=&to= (YYYY-MM-DD). Defaults to the current calendar year; the range is capped at MAX_YEARS. */
export function readRange(rawFrom: unknown, rawTo: unknown) {
  const year = new Date().getUTCFullYear();
  let from = parseDay(rawFrom) ?? new Date(Date.UTC(year, 0, 1));
  let to = parseDay(rawTo) ?? new Date(Date.UTC(year, 11, 31));
  if (from > to) [from, to] = [to, from];
  const limit = new Date(Date.UTC(from.getUTCFullYear() + MAX_YEARS, from.getUTCMonth(), from.getUTCDate() - 1));
  const capped = to > limit;
  if (capped) to = limit;
  return { from: isoDay(from), to: isoDay(to), capped };
}

export async function loadIncomeStatement(ownerId: string, fromDay: string, toDay: string) {
  const from = new Date(fromDay + "T00:00:00Z");
  const end = new Date(new Date(toDay + "T00:00:00Z").getTime() + DAY_MS); // exclusive
  const [accounts, rows, open, unbooked, currencies] = await Promise.all([
    prisma.bookingAccount.findMany({
      where: { ownerId, type: { in: ["INCOME", "EXPENSES"] satisfies BookingAccountType[] } },
      orderBy: [{ position: "asc" }, { number: "asc" }],
      select: { id: true, name: true, parentId: true, type: true, isArchived: true },
    }),
    prisma.$queryRaw<{ accountId: string; day: string; type: "INCOME" | "EXPENSES"; amount: string }[]>`
      SELECT l."bookingAccountId" AS "accountId", to_char(j."date", 'YYYY-MM-DD') AS "day", a."type"::text AS "type", sum(l."amount")::text AS "amount"
      FROM "JournalLine" AS l
      JOIN "Journal" AS j ON j."id" = l."journalId"
      JOIN "BookingAccount" AS a ON a."id" = l."bookingAccountId"
      WHERE j."ownerId" = ${ownerId} AND a."ownerId" = ${ownerId}
        AND a."type"::text IN ('INCOME', 'EXPENSES')
        AND j."date" >= ${from} AND j."date" < ${end}
      GROUP BY 1, 2, 3`,
    // Journals that are started but not balanced yet (missing or partial counter lines).
    prisma.$queryRaw<{ count: number }[]>`
      SELECT count(*)::int AS "count" FROM (
        SELECT j."id" FROM "Journal" AS j JOIN "JournalLine" AS l ON l."journalId" = j."id"
        WHERE j."ownerId" = ${ownerId} AND j."date" >= ${from} AND j."date" < ${end}
        GROUP BY j."id" HAVING sum(l."amount") <> 0 OR bool_and(l."isTransactionLine")
      ) AS s`,
    prisma.transaction.count({
      where: { bucket: { ownerId }, occurredAt: { gte: from, lt: end }, amount: { not: 0 }, journal: { is: null } },
    }),
    prisma.$queryRaw<{ currency: string }[]>`
      SELECT DISTINCT b."currency" FROM "Journal" AS j
      JOIN "Transaction" AS t ON t."id" = j."transactionId"
      JOIN "Bucket" AS b ON b."id" = t."bucketId"
      WHERE j."ownerId" = ${ownerId} AND j."date" >= ${from} AND j."date" < ${end}`,
  ]);
  const values: StatementValue[] = rows.map((row) => {
    const cents = toCents(row.amount);
    // Income is booked in Haben (negative), expenses in Soll (positive).
    return { accountId: row.accountId, day: row.day, cents: row.type === "INCOME" ? -cents : cents };
  });
  return {
    accounts: accounts as StatementAccount[],
    values,
    openJournals: open[0]?.count ?? 0,
    unbookedTransactions: unbooked,
    currencies: currencies.map((row) => row.currency),
  };
}
