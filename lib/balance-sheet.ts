import "server-only";
import { prisma } from "@/lib/prisma";
import { toCents } from "@/lib/journal";
import { countOpenJournals, projectCondition } from "@/lib/income-statement";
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

/**
 * Capital of a project (Einlagen − Entnahmen) per day, as shown in Haben like equity; day null is
 * the opening value. The money of a project usually flows through private buckets whose lines carry
 * no project, so the lines of a project do not balance: what is missing is what the owner put in
 * (positive) or took out (negative).
 */
export type CapitalValue = { day: string | null; cents: number };

/**
 * Balances per account, partner and day. With projectIds only lines of these projects count, and
 * capital holds the derived capital of the projects; unbooked transactions are then not counted.
 */
export async function loadBalanceSheet(ownerId: string, fromDay: string, toDay: string, projectIds: string[] | null = null) {
  const from = new Date(fromDay + "T00:00:00Z");
  const end = new Date(new Date(toDay + "T00:00:00Z").getTime() + DAY_MS); // exclusive
  const [accounts, rows, open, unbooked, currencies] = await Promise.all([
    prisma.bookingAccount.findMany({
      where: { ownerId, type: { in: BALANCE_TYPES } },
      orderBy: [{ position: "asc" }, { number: "asc" }],
      select: { id: true, name: true, parentId: true, type: true, isArchived: true },
    }),
    // Everything up to the end of the range: before the range as one opening value, inside per day.
    // Income and expenses are folded into one result row without account or partner. The partner of a line wins over the
    // counterparty of its transaction, so receivables of free and accrual journals (no transaction) stay attributable.
    prisma.$queryRaw<{ accountId: string | null; partnerId: string | null; partnerName: string | null; day: string | null; type: string; amount: string }[]>`
      SELECT s."accountId", s."partnerId", p."name" AS "partnerName", s."day", s."type", sum(s."amount")::text AS "amount"
      FROM (
        SELECT
          CASE WHEN a."type"::text IN ('INCOME', 'EXPENSES') THEN NULL ELSE l."bookingAccountId" END AS "accountId",
          CASE WHEN a."type"::text IN ('INCOME', 'EXPENSES') THEN NULL ELSE COALESCE(l."partnerId", t."counterpartyId") END AS "partnerId",
          CASE WHEN j."date" < ${from} THEN NULL ELSE to_char(j."date", 'YYYY-MM-DD') END AS "day",
          CASE WHEN a."type"::text IN ('INCOME', 'EXPENSES') THEN 'RESULT' ELSE a."type"::text END AS "type",
          l."amount"
        FROM "JournalLine" AS l
        JOIN "Journal" AS j ON j."id" = l."journalId"
        JOIN "BookingAccount" AS a ON a."id" = l."bookingAccountId"
        LEFT JOIN "Transaction" AS t ON t."id" = j."transactionId"
        WHERE j."ownerId" = ${ownerId} AND a."ownerId" = ${ownerId} AND j."date" < ${end} ${projectCondition(projectIds)}
      ) AS s
      LEFT JOIN "Partner" AS p ON p."id" = s."partnerId"
      GROUP BY 1, 2, 3, 4, 5`,
    countOpenJournals(ownerId, null, end, projectIds),
    projectIds ? 0 : prisma.transaction.count({
      where: { bucket: { ownerId }, occurredAt: { lt: end }, amount: { not: 0 }, journal: { is: null } },
    }),
    prisma.$queryRaw<{ currency: string }[]>`
      SELECT DISTINCT b."currency" FROM "Journal" AS j
      JOIN "Transaction" AS t ON t."id" = j."transactionId"
      JOIN "Bucket" AS b ON b."id" = t."bucketId"
      WHERE j."ownerId" = ${ownerId} AND j."date" < ${end}`,
  ]);
  const partners = new Map<string, string>();
  const capital = new Map<string | null, number>();
  const values: BalanceValue[] = rows.map((row) => {
    if (row.partnerId) partners.set(row.partnerId, row.partnerName ?? "Unbekannter Partner");
    const cents = toCents(row.amount);
    // The project's lines sum up to what its counterpart outside the project received: Soll there is Haben here.
    if (projectIds) capital.set(row.day, (capital.get(row.day) ?? 0) + cents);
    // Soll is positive: assets keep the sign, liabilities, equity and the result flip it.
    const shown = (ASSET_TYPES as readonly string[]).includes(row.type) ? cents : -cents;
    return { accountId: row.accountId, partnerId: row.partnerId, day: row.day, cents: shown };
  });
  return {
    accounts: accounts as BalanceAccount[],
    partners: [...partners].map(([id, name]) => ({ id, name })).sort((a, b) => a.name.localeCompare(b.name, "de")),
    values,
    capital: projectIds ? [...capital].filter(([, cents]) => cents !== 0).map(([day, cents]) => ({ day, cents })) : null,
    openJournals: open,
    unbookedTransactions: unbooked,
    currencies: currencies.map((row) => row.currency),
  };
}
