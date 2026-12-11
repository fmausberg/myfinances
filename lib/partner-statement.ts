import "server-only";
import { Prisma } from "@/generated/prisma/client";
import type { BookingAccountType } from "@/generated/prisma/enums";
import { prisma } from "@/lib/prisma";
import { toCents } from "@/lib/journal";
import { loadProjectFilter } from "@/lib/project-service";

/**
 * Account types that make up what a partner and the owner owe each other:
 * receivables and prepayments (the partner owes), liabilities (the owner owes).
 * Amounts keep their journal sign: Soll positive means the partner owes more.
 */
export const PARTNER_BALANCE_TYPES: BookingAccountType[] = ["RECEIVABLES", "PREPAYMENTS", "LIABILITIES"];

/** The partner of a line is its own partner, else the counterparty of its journal's transaction (as in the reports). */
const partnerWhere = (partnerId: string): Prisma.JournalLineWhereInput => ({
  OR: [{ partnerId }, { partnerId: null, journal: { transaction: { is: { counterpartyId: partnerId } } } }],
});

/** Open balance per partner in cents; positive: the partner owes the owner. Partners at 0 are left out. */
export async function loadPartnerBalances(ownerId: string) {
  const rows = await prisma.$queryRaw<{ partnerId: string; amount: string; count: bigint }[]>`
    SELECT COALESCE(l."partnerId", t."counterpartyId") AS "partnerId", sum(l."amount")::text AS "amount", count(*) AS "count"
    FROM "JournalLine" AS l
    JOIN "Journal" AS j ON j."id" = l."journalId"
    JOIN "BookingAccount" AS a ON a."id" = l."bookingAccountId"
    LEFT JOIN "Transaction" AS t ON t."id" = j."transactionId"
    WHERE j."ownerId" = ${ownerId} AND a."type"::text IN (${Prisma.join(PARTNER_BALANCE_TYPES)})
      AND COALESCE(l."partnerId", t."counterpartyId") IS NOT NULL
    GROUP BY 1`;
  return new Map(rows.map((row) => [row.partnerId, { cents: toCents(row.amount), lines: Number(row.count) }]));
}

export type StatementGroup = { id: string | null; label: string; charged: number; credited: number; net: number };

/**
 * Abrechnung with one partner: every receivable, prepayment and liability line
 * of the partner, what it was for (purpose) and in which project, with the
 * running balance. With a project only its lines (and sub-projects) count;
 * payments usually carry no project, so the overall balance is returned too.
 */
export async function loadPartnerStatement(ownerId: string, partnerId: string, rawProject: unknown) {
  const partner = await prisma.partner.findFirst({ where: { id: partnerId, ownerId }, select: { id: true, name: true, type: true, email: true } });
  if (!partner) return null;
  const project = await loadProjectFilter(ownerId, rawProject);
  const base: Prisma.JournalLineWhereInput = {
    journal: { ownerId },
    bookingAccount: { ownerId, type: { in: PARTNER_BALANCE_TYPES } },
    ...partnerWhere(partner.id),
  };
  const [lines, overall] = await Promise.all([
    prisma.journalLine.findMany({
      where: { ...base, ...(project.ids ? { projectId: { in: project.ids } } : {}) },
      orderBy: [{ journal: { date: "asc" } }, { journal: { number: "asc" } }, { position: "asc" }],
      select: {
        id: true, amount: true, description: true, isClearingLine: true,
        bookingAccount: { select: { name: true, type: true } },
        purposeAccount: { select: { id: true, name: true } },
        project: { select: { id: true, name: true } },
        split: { select: { amount: true, _count: { select: { shares: true } } } },
        journal: {
          select: {
            id: true, number: true, date: true, description: true,
            transaction: { select: { id: true, counterpartyName: true, description: true } },
            accrualOf: { select: { transaction: { select: { id: true, counterpartyName: true, description: true } } } },
          },
        },
      },
    }),
    project.ids ? prisma.journalLine.aggregate({ where: base, _sum: { amount: true } }) : null,
  ]);

  const purposes = new Map<string, StatementGroup>();
  const projects = new Map<string, StatementGroup>();
  const add = (map: Map<string, StatementGroup>, id: string | null, label: string, cents: number) => {
    const group = map.get(id ?? "") ?? { id, label, charged: 0, credited: 0, net: 0 };
    if (cents > 0) group.charged += cents;
    else group.credited -= cents;
    group.net += cents;
    map.set(id ?? "", group);
  };
  let running = 0;
  const items = lines.map((line) => {
    const cents = toCents(line.amount.toFixed(2));
    running += cents;
    const transaction = line.journal.transaction ?? line.journal.accrualOf?.transaction ?? null;
    add(purposes, line.purposeAccount?.id ?? null, line.purposeAccount?.name ?? "Zahlungen und Sonstiges", cents);
    add(projects, line.project?.id ?? null, line.project?.name ?? "Ohne Projekt", cents);
    return {
      id: line.id, cents, running, isClearingLine: line.isClearingLine,
      date: line.journal.date.toISOString().slice(0, 10),
      journal: { id: line.journal.id, number: line.journal.number },
      text: line.description ?? line.journal.description ?? transaction?.counterpartyName ?? transaction?.description ?? null,
      account: line.bookingAccount.name,
      purpose: line.purposeAccount?.name ?? null,
      project: line.project?.name ?? null,
      split: line.split ? { totalCents: toCents(line.split.amount.toFixed(2)), people: line.split._count.shares } : null,
    };
  });
  // Purposes by size, the group without purpose (payments) last.
  const byNet = (a: StatementGroup, b: StatementGroup) => Number(a.id === null) - Number(b.id === null) || Math.abs(b.net) - Math.abs(a.net) || a.label.localeCompare(b.label, "de");
  return {
    partner, project: project.selected, projectOptions: project.options,
    balance: running,
    overallBalance: overall ? toCents(overall._sum.amount?.toFixed(2) ?? "0.00") : running,
    purposes: [...purposes.values()].sort(byNet),
    projects: [...projects.values()].sort(byNet),
    items,
  };
}

export type PartnerStatement = NonNullable<Awaited<ReturnType<typeof loadPartnerStatement>>>;
