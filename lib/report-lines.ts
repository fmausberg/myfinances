import "server-only";
import type { Prisma } from "@/generated/prisma/client";
import type { BookingAccountType } from "@/generated/prisma/enums";
import { prisma } from "@/lib/prisma";
import { toCents } from "@/lib/journal";
import { bookingAccountTypeLabels } from "@/lib/booking-account-types";
import { ASSET_TYPES } from "@/lib/balance-sheet";
import { loadProjectFilter } from "@/lib/project-service";
import { periodLabel } from "@/lib/report-periods";
import { NO_PARTNER_PARAM, type ReportKind } from "@/lib/report-lines-href";

const DAY_MS = 24 * 60 * 60 * 1000;
export const REPORT_LINES_LIMIT = 2000;
const TYPES = Object.keys(bookingAccountTypeLabels) as BookingAccountType[];

/** Title of the page, e.g. "Einladung und Bewirtung · Freundin · Aug. 2026" or "Forderungen · Ohne Partner · bis 31.08.2026". */
export async function reportLinesTitle(ownerId: string, search: Record<string, string | string[] | undefined>) {
  const account = one(search.account);
  const partner = one(search.partner);
  const from = one(search.from) || undefined;
  const to = one(search.to);
  const types = one(search.types)?.split(",").filter((type): type is BookingAccountType => (TYPES as string[]).includes(type)) ?? [];
  const [accountName, partnerName] = await Promise.all([
    account ? prisma.bookingAccount.findFirst({ where: { id: account, ownerId }, select: { name: true } }).then((row) => row?.name) : undefined,
    partner && partner !== NO_PARTNER_PARAM ? prisma.partner.findFirst({ where: { id: partner, ownerId }, select: { name: true } }).then((row) => row?.name) : undefined,
  ]);
  const period = !isDay(to) ? null : from && isDay(from) ? periodLabel(from, to) : `bis ${shortDate.format(new Date(to + "T00:00:00Z"))}`;
  return [
    accountName ?? (types.length ? types.map((type) => bookingAccountTypeLabels[type]).join(" + ") : "Buchungszeilen"),
    partner === NO_PARTNER_PARAM ? "Ohne Partner" : partnerName,
    period,
  ].filter(Boolean).join(" · ");
}

const shortDate = new Intl.DateTimeFormat("de-DE", { day: "2-digit", month: "2-digit", year: "numeric", timeZone: "UTC" });
const isDay =(raw: unknown): raw is string => typeof raw === "string" && /^\d{4}-\d{2}-\d{2}$/.test(raw) && !Number.isNaN(Date.parse(raw + "T00:00:00Z"));
const one = (raw: string | string[] | undefined) => (Array.isArray(raw) ? raw[0] : raw);

/**
 * Journal lines behind a report cell, with the amount as the report shows it (effect), so the
 * effects add up to the cell. Partner is the line's partner, else the counterparty of the journal's
 * transaction, like in the reports. Returns null when the parameters name nothing of the owner.
 */
export async function loadReportLines(ownerId: string, search: Record<string, string | string[] | undefined>) {
  const report: ReportKind = one(search.report) === "balance" ? "balance" : "income";
  const rawFrom = one(search.from) || undefined;
  const rawTo = one(search.to);
  if (!isDay(rawTo) || (rawFrom !== undefined && !isDay(rawFrom))) return null;
  const from = rawFrom ?? null;
  const to = rawTo;

  const accounts = await prisma.bookingAccount.findMany({ where: { ownerId }, select: { id: true, name: true, parentId: true, type: true } });
  const rawAccount = one(search.account);
  const rawTypes = one(search.types)?.split(",").filter((type): type is BookingAccountType => (TYPES as string[]).includes(type)) ?? [];
  let accountIds: string[];
  let label: string;
  if (rawAccount) {
    const account = accounts.find((item) => item.id === rawAccount);
    if (!account) return null;
    // The account and all its sub-accounts, as the report sums them up.
    const ids = new Set([account.id]);
    for (let grew = true; grew;) {
      grew = false;
      for (const item of accounts) if (item.parentId && ids.has(item.parentId) && !ids.has(item.id)) { ids.add(item.id); grew = true; }
    }
    accountIds = [...ids];
    label = account.name;
  } else if (rawTypes.length) {
    accountIds = accounts.filter((item) => rawTypes.includes(item.type)).map((item) => item.id);
    label = rawTypes.map((type) => bookingAccountTypeLabels[type]).join(" + ");
  } else return null;

  const rawPartner = one(search.partner);
  let partnerLabel: string | null = null;
  let partnerWhere: Prisma.JournalLineWhereInput = {};
  if (rawPartner === NO_PARTNER_PARAM) {
    partnerLabel = "Ohne Partner";
    partnerWhere = { partnerId: null, OR: [{ journal: { transactionId: null } }, { journal: { transaction: { is: { counterpartyId: null } } } }] };
  } else if (rawPartner) {
    const partner = await prisma.partner.findFirst({ where: { id: rawPartner, ownerId }, select: { id: true, name: true } });
    if (!partner) return null;
    partnerLabel = partner.name;
    partnerWhere = { OR: [{ partnerId: partner.id }, { partnerId: null, journal: { transaction: { is: { counterpartyId: partner.id } } } }] };
  }

  const project = await loadProjectFilter(ownerId, one(search.project));
  const where: Prisma.JournalLineWhereInput = {
    bookingAccountId: { in: accountIds },
    journal: {
      ownerId,
      date: { ...(from ? { gte: new Date(from + "T00:00:00Z") } : {}), lt: new Date(Date.parse(to + "T00:00:00Z") + DAY_MS) },
    },
    ...(project.ids ? { projectId: { in: project.ids } } : {}),
    ...partnerWhere,
  };

  const typeOf = new Map(accounts.map((account) => [account.id, account.type]));
  const selectedTypes = new Set(accountIds.map((id) => typeOf.get(id)!));
  const onlyExpenses = selectedTypes.size === 1 && selectedTypes.has("EXPENSES");
  // As the report shows it: Soll positive for assets (and expenses in the income statement), else Haben positive.
  const effect = (type: BookingAccountType, cents: number) =>
    (report === "income" ? onlyExpenses : (ASSET_TYPES as readonly string[]).includes(type)) ? cents : -cents;

  const [lines, totals, count] = await Promise.all([
    prisma.journalLine.findMany({
      where,
      orderBy: [{ journal: { date: "asc" } }, { journal: { number: "asc" } }, { position: "asc" }],
      take: REPORT_LINES_LIMIT,
      select: {
        id: true, number: true, amount: true, description: true, isTransactionLine: true, isClearingLine: true, spreadFrom: true, spreadTo: true,
        bookingAccount: { select: { id: true, name: true, type: true } },
        partner: { select: { id: true, name: true } },
        project: { select: { id: true, name: true } },
        journal: {
          select: {
            id: true, number: true, date: true, description: true,
            transaction: { select: transactionSelect },
            accrualOf: { select: { id: true, number: true, date: true, transaction: { select: transactionSelect } } },
          },
        },
      },
    }),
    prisma.journalLine.groupBy({ by: ["bookingAccountId"], where, _sum: { amount: true } }),
    prisma.journalLine.count({ where }),
  ]);

  const total = totals.reduce((sum, row) => sum + effect(typeOf.get(row.bookingAccountId)!, toCents(row._sum.amount?.toString() ?? "0")), 0);
  let running = 0;
  return {
    report, from, to, label, partnerLabel, project: project.selected, count, total,
    lines: lines.map((line) => {
      const cents = toCents(line.amount.toString());
      const direct = line.journal.transaction;
      const counterparty = direct?.counterparty ?? null;
      const shown = effect(line.bookingAccount.type, cents);
      return {
        ...line,
        cents,
        effect: shown,
        running: running += shown,
        // Effective partner as the reports count it, and where it comes from.
        effectivePartner: line.partner ?? counterparty,
        partnerSource: line.partner ? "line" as const : counterparty ? "transaction" as const : null,
        transaction: direct ?? line.journal.accrualOf?.transaction ?? null,
      };
    }),
  };
}

const transactionSelect = {
  id: true, number: true, amount: true, occurredAt: true, valueDate: true, description: true, counterpartyName: true, reference: true, source: true,
  counterparty: { select: { id: true, name: true } },
  bucket: { select: { name: true, currency: true } },
} as const;
