import "server-only";
import { Prisma } from "@/generated/prisma/client";
import { prisma } from "@/lib/prisma";
import { toCents } from "@/lib/journal";
import type { BookingAccountType } from "@/generated/prisma/enums";

const DAY_MS = 24 * 60 * 60 * 1000;
export const MAX_YEARS = 10;

export type StatementAccount = { id: string; name: string; parentId: string | null; type: "INCOME" | "EXPENSES"; isArchived: boolean };
export type StatementPartner = { id: string; name: string };
/** Booked amount of one account and partner on one day, as shown: income and expenses are both positive in their normal direction. */
export type StatementValue = { accountId: string; partnerId: string | null; day: string; cents: number };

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

/** SQL condition on journal line alias l: only lines of these projects; everything when null. */
export function projectCondition(projectIds: string[] | null) {
  return projectIds ? Prisma.sql`AND l."projectId" IN (${Prisma.join(projectIds)})` : Prisma.empty;
}

/**
 * Journals that are started but not balanced yet (missing or partial counter lines), from from (or the
 * beginning) until before end. With projects: only journals holding a line of one of them.
 */
export async function countOpenJournals(ownerId: string, from: Date | null, end: Date, projectIds: string[] | null) {
  const rows = await prisma.$queryRaw<{ count: number }[]>`
    SELECT count(*)::int AS "count" FROM (
      SELECT j."id" FROM "Journal" AS j JOIN "JournalLine" AS l ON l."journalId" = j."id"
      WHERE j."ownerId" = ${ownerId} AND j."date" < ${end} ${from ? Prisma.sql`AND j."date" >= ${from}` : Prisma.empty}
      GROUP BY j."id" HAVING (sum(l."amount") <> 0 OR bool_and(l."isTransactionLine"))
        ${projectIds ? Prisma.sql`AND bool_or(l."projectId" IN (${Prisma.join(projectIds)}))` : Prisma.empty}
    ) AS s`;
  return rows[0]?.count ?? 0;
}

/**
 * Income and expenses per account and day. With projectIds only lines of these projects count;
 * unbooked transactions are then not counted, as they belong to no project yet.
 */
export async function loadIncomeStatement(ownerId: string, fromDay: string, toDay: string, projectIds: string[] | null = null) {
  const from = new Date(fromDay + "T00:00:00Z");
  const end = new Date(new Date(toDay + "T00:00:00Z").getTime() + DAY_MS); // exclusive
  const [accounts, rows, open, unbooked, currencies] = await Promise.all([
    prisma.bookingAccount.findMany({
      where: { ownerId, type: { in: ["INCOME", "EXPENSES"] satisfies BookingAccountType[] } },
      orderBy: [{ position: "asc" }, { number: "asc" }],
      select: { id: true, name: true, parentId: true, type: true, isArchived: true },
    }),
    // The partner of a line wins over the counterparty of its transaction, like in the balance sheet.
    prisma.$queryRaw<{ accountId: string; partnerId: string | null; partnerName: string | null; day: string; type: "INCOME" | "EXPENSES"; amount: string }[]>`
      SELECT l."bookingAccountId" AS "accountId", COALESCE(l."partnerId", t."counterpartyId") AS "partnerId", p."name" AS "partnerName",
        to_char(j."date", 'YYYY-MM-DD') AS "day", a."type"::text AS "type", sum(l."amount")::text AS "amount"
      FROM "JournalLine" AS l
      JOIN "Journal" AS j ON j."id" = l."journalId"
      JOIN "BookingAccount" AS a ON a."id" = l."bookingAccountId"
      LEFT JOIN "Transaction" AS t ON t."id" = j."transactionId"
      LEFT JOIN "Partner" AS p ON p."id" = COALESCE(l."partnerId", t."counterpartyId")
      WHERE j."ownerId" = ${ownerId} AND a."ownerId" = ${ownerId}
        AND a."type"::text IN ('INCOME', 'EXPENSES')
        AND j."date" >= ${from} AND j."date" < ${end} ${projectCondition(projectIds)}
      GROUP BY 1, 2, 3, 4, 5`,
    countOpenJournals(ownerId, from, end, projectIds),
    projectIds ? 0 : prisma.transaction.count({
      where: { bucket: { ownerId }, occurredAt: { gte: from, lt: end }, amount: { not: 0 }, journal: { is: null } },
    }),
    prisma.$queryRaw<{ currency: string }[]>`
      SELECT DISTINCT b."currency" FROM "Journal" AS j
      JOIN "Transaction" AS t ON t."id" = j."transactionId"
      JOIN "Bucket" AS b ON b."id" = t."bucketId"
      WHERE j."ownerId" = ${ownerId} AND j."date" >= ${from} AND j."date" < ${end}`,
  ]);
  const partners = new Map<string, string>();
  const values: StatementValue[] = rows.map((row) => {
    if (row.partnerId) partners.set(row.partnerId, row.partnerName ?? "Unbekannter Partner");
    const cents = toCents(row.amount);
    // Income is booked in Haben (negative), expenses in Soll (positive).
    return { accountId: row.accountId, partnerId: row.partnerId, day: row.day, cents: row.type === "INCOME" ? -cents : cents };
  });
  return {
    accounts: accounts as StatementAccount[],
    partners: [...partners].map(([id, name]) => ({ id, name })).sort((a, b) => a.name.localeCompare(b.name, "de")) as StatementPartner[],
    values,
    openJournals: open,
    unbookedTransactions: unbooked,
    currencies: currencies.map((row) => row.currency),
  };
}
