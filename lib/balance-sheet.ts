import "server-only";
import { prisma } from "@/lib/prisma";
import { toCents } from "@/lib/journal";
import type { BookingAccountType } from "@/generated/prisma/enums";

const DAY_MS = 24 * 60 * 60 * 1000;

export const ASSET_TYPES = ["LIQUID_ASSETS", "RECEIVABLES", "PREPAYMENTS", "OTHER_CURRENT_ASSETS", "NON_CURRENT_ASSETS"] as const satisfies BookingAccountType[];
export type BalanceSheetType = (typeof ASSET_TYPES)[number] | "LIABILITIES" | "EQUITY";
const BALANCE_TYPES: BalanceSheetType[] = [...ASSET_TYPES, "LIABILITIES", "EQUITY"];

export type BalanceAccount = { id: string; name: string; parentId: string | null; type: BalanceSheetType; isArchived: boolean };
export type BalancePartner = { id: string; name: string };
/**
 * Change of one account (and partner) on one day, as shown: assets are positive in Soll,
 * liabilities and equity positive in Haben. day null is the opening balance before the range.
 * accountId null is the accumulated result (income − expenses), which belongs to equity.
 */
export type BalanceValue = { accountId: string | null; partnerId: string | null; day: string | null; cents: number };

export async function loadBalanceSheet(ownerId: string, fromDay: string, toDay: string) {
  const from = new Date(fromDay + "T00:00:00Z");
  const end = new Date(new Date(toDay + "T00:00:00Z").getTime() + DAY_MS); // exclusive
  const [accounts, rows, open, unbooked, currencies] = await Promise.all([
    prisma.bookingAccount.findMany({
      where: { ownerId, type: { in: BALANCE_TYPES } },
      orderBy: [{ position: "asc" }, { number: "asc" }],
      select: { id: true, name: true, parentId: true, type: true, isArchived: true },
    }),
    // Everything up to the end of the range: before the range as one opening value, inside per day.
    // Income and expenses are folded into one result row without account or partner.
    prisma.$queryRaw<{ accountId: string | null; partnerId: string | null; partnerName: string | null; day: string | null; type: string; amount: string }[]>`
      SELECT s."accountId", s."partnerId", p."name" AS "partnerName", s."day", s."type", sum(s."amount")::text AS "amount"
      FROM (
        SELECT
          CASE WHEN a."type"::text IN ('INCOME', 'EXPENSES') THEN NULL ELSE l."bookingAccountId" END AS "accountId",
          CASE WHEN a."type"::text IN ('INCOME', 'EXPENSES') THEN NULL ELSE t."counterpartyId" END AS "partnerId",
          CASE WHEN j."date" < ${from} THEN NULL ELSE to_char(j."date", 'YYYY-MM-DD') END AS "day",
          CASE WHEN a."type"::text IN ('INCOME', 'EXPENSES') THEN 'RESULT' ELSE a."type"::text END AS "type",
          l."amount"
        FROM "JournalLine" AS l
        JOIN "Journal" AS j ON j."id" = l."journalId"
        JOIN "BookingAccount" AS a ON a."id" = l."bookingAccountId"
        LEFT JOIN "Transaction" AS t ON t."id" = j."transactionId"
        WHERE j."ownerId" = ${ownerId} AND a."ownerId" = ${ownerId} AND j."date" < ${end}
      ) AS s
      LEFT JOIN "Partner" AS p ON p."id" = s."partnerId"
      GROUP BY 1, 2, 3, 4, 5`,
    // Journals that are started but not balanced yet (missing or partial counter lines).
    prisma.$queryRaw<{ count: number }[]>`
      SELECT count(*)::int AS "count" FROM (
        SELECT j."id" FROM "Journal" AS j JOIN "JournalLine" AS l ON l."journalId" = j."id"
        WHERE j."ownerId" = ${ownerId} AND j."date" < ${end}
        GROUP BY j."id" HAVING sum(l."amount") <> 0 OR bool_and(l."isTransactionLine")
      ) AS s`,
    prisma.transaction.count({
      where: { bucket: { ownerId }, occurredAt: { lt: end }, amount: { not: 0 }, journal: { is: null } },
    }),
    prisma.$queryRaw<{ currency: string }[]>`
      SELECT DISTINCT b."currency" FROM "Journal" AS j
      JOIN "Transaction" AS t ON t."id" = j."transactionId"
      JOIN "Bucket" AS b ON b."id" = t."bucketId"
      WHERE j."ownerId" = ${ownerId} AND j."date" < ${end}`,
  ]);
  const partners = new Map<string, string>();
  const values: BalanceValue[] = rows.map((row) => {
    if (row.partnerId) partners.set(row.partnerId, row.partnerName ?? "Unbekannter Partner");
    const cents = toCents(row.amount);
    // Soll is positive: assets keep the sign, liabilities, equity and the result flip it.
    const shown = (ASSET_TYPES as readonly string[]).includes(row.type) ? cents : -cents;
    return { accountId: row.accountId, partnerId: row.partnerId, day: row.day, cents: shown };
  });
  return {
    accounts: accounts as BalanceAccount[],
    partners: [...partners].map(([id, name]) => ({ id, name })).sort((a, b) => a.name.localeCompare(b.name, "de")),
    values,
    openJournals: open[0]?.count ?? 0,
    unbookedTransactions: unbooked,
    currencies: currencies.map((row) => row.currency),
  };
}
