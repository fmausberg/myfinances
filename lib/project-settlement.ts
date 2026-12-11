import "server-only";
import { Prisma } from "@/generated/prisma/client";
import type { BookingAccountType } from "@/generated/prisma/enums";
import { prisma } from "@/lib/prisma";
import { fromCents, postingAccountOptions, postingAccountSelect, toCents, type CollectedEditorLine } from "@/lib/journal";
import { PARTNER_BALANCE_TYPES, loadPartnerBalances } from "@/lib/partner-statement";
import { projectOptions, projectSelect, projectWithDescendants } from "@/lib/project";
import { splitShareSuggestions } from "@/lib/split";

/** Open amount of one partner on one account within one project, in cents; Soll positive (the partner owes). */
export type SettlementBalance = { partnerId: string; accountId: string; projectId: string; cents: number };
export type SettlementLine = SettlementBalance;

/**
 * Abrechnung of a project: per partner, every account balance is booked to 0 and
 * the net goes to one account picked by target (a receivable when the partner
 * owes, a liability when the owner owes), on the settled project. Lines on the
 * same account and project are merged, lines of 0 left out, so a partner who is
 * already settled gets no lines. Partners without a target account are skipped.
 * The lines of all partners balance: each partner's lines sum to 0.
 */
export function settlementLines(
  balances: SettlementBalance[],
  projectId: string,
  target: (partnerId: string, netCents: number) => string | null,
): { lines: SettlementLine[]; skipped: string[] } {
  const byPartner = new Map<string, SettlementBalance[]>();
  for (const balance of balances) byPartner.set(balance.partnerId, [...(byPartner.get(balance.partnerId) ?? []), balance]);
  const lines: SettlementLine[] = [];
  const skipped: string[] = [];
  for (const [partnerId, own] of byPartner) {
    const net = own.reduce((sum, balance) => sum + balance.cents, 0);
    const merged = new Map<string, SettlementLine>();
    const add = (accountId: string, project: string, cents: number) => {
      const key = `${accountId}|${project}`;
      const line = merged.get(key) ?? { partnerId, accountId, projectId: project, cents: 0 };
      line.cents += cents;
      merged.set(key, line);
    };
    for (const balance of own) add(balance.accountId, balance.projectId, -balance.cents);
    if (net !== 0) {
      const accountId = target(partnerId, net);
      if (!accountId) {
        skipped.push(partnerId);
        continue;
      }
      add(accountId, projectId, net);
    }
    lines.push(...[...merged.values()].filter((line) => line.cents !== 0));
  }
  return { lines, skipped };
}

const typeOrder: BookingAccountType[] = ["RECEIVABLES", "PREPAYMENTS", "LIABILITIES"];

/**
 * Auswertung of a project for its Abrechnung: what each partner owes or is owed
 * on every receivable, prepayment and liability account within the project (and
 * its sub-projects), plus the draft lines of the Abrechnungsbuchungssatz.
 * The partner of a line is its own partner, else the counterparty of its
 * journal's transaction, as in the partner statement.
 */
export async function loadProjectSettlement(ownerId: string, projectId: string) {
  const projects = await prisma.project.findMany({
    where: { ownerId },
    select: { ...projectSelect, description: true, startDate: true, endDate: true, participants: { orderBy: [{ position: "asc" }, { number: "asc" }], select: { partnerId: true } } },
  });
  const project = projects.find((item) => item.id === projectId);
  if (!project) return null;
  const ids = projectWithDescendants(project.id, projects);
  const label = projectOptions(projects).find((option) => option.id === project.id)?.label ?? project.name;

  const [rows, accounts, overall, totals] = await Promise.all([
    prisma.$queryRaw<{ partnerId: string | null; accountId: string; projectId: string; amount: string }[]>`
      SELECT COALESCE(l."partnerId", t."counterpartyId") AS "partnerId", l."bookingAccountId" AS "accountId", l."projectId", sum(l."amount")::text AS "amount"
      FROM "JournalLine" AS l
      JOIN "Journal" AS j ON j."id" = l."journalId"
      JOIN "BookingAccount" AS a ON a."id" = l."bookingAccountId"
      LEFT JOIN "Transaction" AS t ON t."id" = j."transactionId"
      WHERE j."ownerId" = ${ownerId} AND l."projectId" IN (${Prisma.join(ids)}) AND a."type"::text IN (${Prisma.join(PARTNER_BALANCE_TYPES)})
      GROUP BY 1, 2, 3`,
    prisma.bookingAccount.findMany({ where: { ownerId }, select: postingAccountSelect }),
    loadPartnerBalances(ownerId),
    prisma.$queryRaw<{ type: string; amount: string }[]>`
      SELECT a."type"::text AS "type", sum(l."amount")::text AS "amount"
      FROM "JournalLine" AS l
      JOIN "Journal" AS j ON j."id" = l."journalId"
      JOIN "BookingAccount" AS a ON a."id" = l."bookingAccountId"
      WHERE j."ownerId" = ${ownerId} AND l."projectId" IN (${Prisma.join(ids)}) AND a."type"::text IN ('INCOME', 'EXPENSES')
      GROUP BY 1`,
  ]);

  const balances: SettlementBalance[] = [];
  const unassigned = new Map<string, number>();
  for (const row of rows) {
    const cents = toCents(row.amount);
    if (cents === 0) continue;
    if (row.partnerId) balances.push({ partnerId: row.partnerId, accountId: row.accountId, projectId: row.projectId, cents });
    else unassigned.set(row.accountId, (unassigned.get(row.accountId) ?? 0) + cents);
  }

  const partnerIds = [...new Set([...project.participants.map((item) => item.partnerId), ...balances.map((balance) => balance.partnerId)])];
  const partners = await prisma.partner.findMany({ where: { ownerId, id: { in: partnerIds } }, select: { id: true, name: true } });
  const partnerName = new Map(partners.map((partner) => [partner.id, partner.name]));

  // Target account: the standard accounts for partners, else the partner's own account of that side with the largest balance.
  const options = postingAccountOptions(accounts);
  const postable = new Map(options.map((option) => [option.id, option.type]));
  const suggestions = splitShareSuggestions(accounts, options);
  const target = (partnerId: string, net: number) => {
    const preferred = net > 0 ? suggestions.debit : suggestions.credit;
    if (preferred) return preferred;
    const wanted: BookingAccountType[] = net > 0 ? ["RECEIVABLES", "PREPAYMENTS"] : ["LIABILITIES"];
    return balances
      .filter((balance) => balance.partnerId === partnerId && wanted.includes(postable.get(balance.accountId)!))
      .sort((a, b) => Math.abs(b.cents) - Math.abs(a.cents))[0]?.accountId ?? null;
  };
  const byName = (a: string, b: string) => (partnerName.get(a) ?? "").localeCompare(partnerName.get(b) ?? "", "de");
  const settlement = settlementLines([...balances].sort((a, b) => byName(a.partnerId, b.partnerId)), project.id, target);

  const accountById = new Map(accounts.map((account) => [account.id, account]));
  const columns = [...new Set([...balances.map((balance) => balance.accountId), ...unassigned.keys()])]
    .map((id) => ({ id, name: accountById.get(id)?.name ?? "Unbekanntes Konto", type: accountById.get(id)?.type ?? "RECEIVABLES" }))
    .sort((a, b) => typeOrder.indexOf(a.type) - typeOrder.indexOf(b.type) || a.name.localeCompare(b.name, "de"));

  const partnerRows = partnerIds
    .filter((id) => partnerName.has(id))
    .sort(byName)
    .map((id) => {
      const cells: Record<string, number> = {};
      for (const balance of balances) if (balance.partnerId === id) cells[balance.accountId] = (cells[balance.accountId] ?? 0) + balance.cents;
      return {
        id, name: partnerName.get(id)!, cells,
        net: Object.values(cells).reduce((sum, cents) => sum + cents, 0),
        overall: overall.get(id)?.cents ?? 0,
        settlementLines: settlement.lines.filter((line) => line.partnerId === id).length,
        skipped: settlement.skipped.includes(id),
      };
    });

  let income = 0;
  let expenses = 0;
  for (const row of totals) {
    if (row.type === "INCOME") income -= toCents(row.amount);
    else expenses += toCents(row.amount);
  }

  const isoDay = (date: Date) => date.toISOString().slice(0, 10);
  const draft: CollectedEditorLine[] = settlement.lines.map((line) => ({
    accountId: line.accountId, amount: fromCents(line.cents), description: null, partnerId: line.partnerId, projectId: line.projectId,
    service: null, purposeAccountId: null, split: null,
  }));

  return {
    project: {
      id: project.id, number: project.number, name: project.name, label, description: project.description, status: project.status,
      startDate: project.startDate ? isoDay(project.startDate) : null, endDate: project.endDate ? isoDay(project.endDate) : null,
      hasChildren: ids.length > 1,
    },
    income, expenses,
    columns,
    partners: partnerRows,
    unassigned: unassigned.size ? { cells: Object.fromEntries(unassigned), net: [...unassigned.values()].reduce((sum, cents) => sum + cents, 0) } : null,
    draft: { description: `Abrechnung ${label}`, lines: draft },
  };
}

export type ProjectSettlement = NonNullable<Awaited<ReturnType<typeof loadProjectSettlement>>>;
