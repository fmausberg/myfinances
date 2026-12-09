import "server-only";
import { prisma } from "@/lib/prisma";
import { parseAmount, parseDate } from "@/lib/csv-import";
import { lockBucket } from "@/lib/balance-service";
import {
  MAX_SPREAD_MONTHS, accrualAccountTypes, accrualCase, accrualCases, fromCents, monthCount, parseMonth, postingAccountOptions, postingAccountSelect,
  spreadMonthly, toCents, type AccrualCase, type LineService, type Month,
} from "@/lib/journal";
import { readPartnerChoice, type PartnerChoice } from "@/lib/partner-choice";
import { resolvePartnerChoices } from "@/lib/partner-service";

/** Validation or access error whose message can be shown to the user as is. */
export class JournalError extends Error {}

const MAX_LINES = 50;

/**
 * Returns the journal of a transaction, creating it with its transaction line
 * (bucket account, transaction amount) on first use. Runs under the bucket lock,
 * so the copied amount cannot race a balance recalculation.
 */
export async function openTransactionJournal(ownerId: string, transactionId: string) {
  const owned = await prisma.transaction.findFirst({
    where: { id: transactionId, bucket: { ownerId } },
    select: { id: true, bucketId: true },
  });
  if (!owned) throw new JournalError("Transaktion nicht gefunden oder kein Zugriff.");
  return prisma.$transaction(async (tx) => {
    await lockBucket(tx, owned.bucketId);
    const existing = await tx.journal.findUnique({ where: { transactionId: owned.id }, select: { id: true } });
    if (existing) return existing;
    const transaction = await tx.transaction.findUniqueOrThrow({
      where: { id: owned.id },
      select: { amount: true, occurredAt: true, bucket: { select: { bookingAccountId: true } } },
    });
    return tx.journal.create({
      data: {
        ownerId, transactionId: owned.id, date: transaction.occurredAt,
        lines: { create: { bookingAccountId: transaction.bucket.bookingAccountId, amount: transaction.amount, isTransactionLine: true } },
      },
      select: { id: true },
    });
  });
}

export type JournalLineInput = {
  accountId: string; debit: string; credit: string; description: string;
  partner?: PartnerChoice;
  /** Projekt of the line; empty or missing for none. */
  projectId?: string | null;
  /** Abweichendes Leistungsdatum: a day ("YYYY-MM-DD") or months ("YYYY-MM") to spread over; null for the payment day. */
  service?: LineService;
};
/** Clearing account per accrual case that occurs in the journal. */
export type JournalAccrualAccounts = Partial<Record<AccrualCase, string>>;
export type JournalInput = {
  description: string; lines: JournalLineInput[]; accrualAccounts?: JournalAccrualAccounts | null;
  /** Buchungsdatum ("YYYY-MM-DD") of a journal without a transaction; ignored for transaction journals, which follow their transaction. */
  date?: string;
};

const MAX_SERVICE_DAYS = 120;

const dayFormat = new Intl.DateTimeFormat("de-DE", { dateStyle: "medium", timeZone: "UTC" });
const isoDay = (date: Date) => date.toISOString().slice(0, 10);
const utcDay = (day: string) => new Date(day + "T00:00:00Z");

const text = (value: unknown) => (typeof value === "string" ? value.trim() : "");

function readAmount(raw: string, row: number) {
  if (/[+-]/.test(raw)) throw new JournalError(`Zeile ${row}: Bitte gib Beträge ohne Vorzeichen an und nutze die Spalte Soll oder Haben.`);
  const amount = parseAmount(raw, raw.includes(",") ? "," : ".");
  if (amount === null) throw new JournalError(`Zeile ${row}: Bitte gib den Betrag als Zahl mit höchstens zwei Nachkommastellen an, z. B. 12,50.`);
  if (!/[1-9]/.test(amount)) throw new JournalError(`Zeile ${row}: Der Betrag darf nicht 0 sein.`);
  return amount;
}

type ReadService = { kind: "day"; day: string } | { kind: "spread"; from: Month; to: Month } | null;

function readService(input: unknown, row: number): ReadService {
  if (input === null || input === undefined) return null;
  const raw = (typeof input === "object" ? input : {}) as Record<string, unknown>;
  if ("date" in raw) {
    const date = parseDate(text(raw.date), "YYYY-MM-DD");
    if (!date) throw new JournalError(`Zeile ${row}: Bitte gib ein gültiges Leistungsdatum an.`);
    return { kind: "day", day: isoDay(date) };
  }
  const from = parseMonth(text(raw.from));
  const to = parseMonth(text(raw.to));
  if (!from || !to) throw new JournalError(`Zeile ${row}: Bitte gib für die Verteilung einen gültigen Von- und Bis-Monat an.`);
  const count = monthCount(from, to);
  if (count < 1) throw new JournalError(`Zeile ${row}: Der Bis-Monat liegt vor dem Von-Monat.`);
  if (count > MAX_SPREAD_MONTHS) throw new JournalError(`Zeile ${row}: Es können höchstens ${MAX_SPREAD_MONTHS} Monate verteilt werden.`);
  return { kind: "spread", from, to };
}

function readAccrualAccounts(input: unknown): JournalAccrualAccounts {
  if (!input || typeof input !== "object") return {};
  const raw = input as Record<string, unknown>;
  return Object.fromEntries(Object.keys(accrualCases).flatMap((key) => (text(raw[key]) ? [[key, text(raw[key])]] : [])));
}

/** Validates the editor payload. Completely empty rows are ignored. */
export function readJournalInput(input: unknown) {
  const value = (input ?? {}) as Partial<Record<keyof JournalInput, unknown>>;
  if (!Array.isArray(value.lines)) throw new JournalError("Ungültige Buchungszeilen.");
  const rows = value.lines.map((line: unknown) => {
    const raw = (line ?? {}) as Partial<Record<keyof JournalLineInput, unknown>>;
    return {
      accountId: text(raw.accountId), debit: text(raw.debit), credit: text(raw.credit), description: text(raw.description),
      partner: readPartnerChoice(raw.partner), projectId: text(raw.projectId), service: raw.service,
    };
  }).filter((line) => line.accountId || line.debit || line.credit || line.description);
  if (rows.length > MAX_LINES) throw new JournalError(`Ein Buchungssatz kann höchstens ${MAX_LINES} Gegenbuchungen enthalten.`);
  const lines = rows.map((line, index) => {
    const row = index + 1;
    if (!line.accountId) throw new JournalError(`Zeile ${row}: Bitte wähle ein Konto.`);
    if (line.debit && line.credit) throw new JournalError(`Zeile ${row}: Bitte trage den Betrag entweder im Soll oder im Haben ein.`);
    if (!line.debit && !line.credit) throw new JournalError(`Zeile ${row}: Bitte gib einen Betrag im Soll oder im Haben an.`);
    const amount = line.debit ? readAmount(line.debit, row) : "-" + readAmount(line.credit, row);
    if (line.partner === undefined) throw new JournalError(`Zeile ${row}: Ungültiger Partner.`);
    const service = readService(line.service, row);
    if (service?.kind === "spread" && Math.abs(toCents(amount)) < monthCount(service.from, service.to)) {
      throw new JournalError(`Zeile ${row}: Der Betrag ist zu klein, um ihn auf ${monthCount(service.from, service.to)} Monate zu verteilen.`);
    }
    return {
      bookingAccountId: line.accountId, amount, description: line.description.slice(0, 200) || null, partner: line.partner, projectId: line.projectId || null, service,
    };
  });
  const date = text(value.date) ? parseDate(text(value.date), "YYYY-MM-DD") : null;
  if (text(value.date) && !date) throw new JournalError("Bitte gib ein gültiges Buchungsdatum an.");
  return { description: text(value.description).slice(0, 1000) || null, lines, accrualAccounts: readAccrualAccounts(value.accrualAccounts), date };
}

/**
 * Free journals (Buchungssatz ohne Transaktion, e.g. a receivable on the day of a business trip)
 * carry their own date, need at least two lines and must balance: nothing is booked on them later.
 */
function checkFreeJournal(input: ReturnType<typeof readJournalInput>) {
  if (!input.date) throw new JournalError("Bitte gib ein Buchungsdatum an.");
  if (input.lines.some((line) => line.service)) throw new JournalError("Ein abweichendes Leistungsdatum ist nur im Buchungssatz einer Transaktion möglich.");
  if (input.lines.length < 2) throw new JournalError("Ein Buchungssatz ohne Transaktion braucht mindestens eine Soll- und eine Habenzeile.");
  const difference = input.lines.reduce((sum, line) => sum + toCents(line.amount), 0);
  if (difference !== 0) {
    throw new JournalError(`Soll und Haben müssen übereinstimmen; es fehlen ${(Math.abs(difference) / 100).toFixed(2).replace(".", ",")} im ${difference > 0 ? "Haben" : "Soll"}.`);
  }
}

/** Creates a journal without a transaction; see saveOwnedJournal. */
export async function createOwnedJournal(ownerId: string, input: unknown) {
  return saveJournalLines(ownerId, null, input);
}

const monthStart = ({ year, month }: Month) => new Date(Date.UTC(year, month - 1, 1));

/**
 * Replaces the counter lines of a journal. The transaction line is never touched.
 * Unbalanced transaction journals may be saved; they stay open until Soll equals Haben.
 * Journals without a transaction must balance and take their date from the input.
 *
 * Abweichendes Leistungsdatum: each counter line may carry its own service day,
 * or be spread evenly over months (one share per month, dated on its ultimo).
 * Counter lines are grouped by service day; every day other than the payment
 * day gets an accrual journal on that day holding its counter lines, balanced
 * by clearing lines on the accrual account. The transaction journal books the
 * opposite clearing lines against the bucket on the payment day. Clearing lines
 * are written per service day, partner and project, so open receivables and
 * liabilities stay attributable, also in the balance sheet of a project. The accrual account follows the case of each day (service
 * before or after the payment, money out or in); the user picks one per case.
 * Accrual journals are always balanced, so any difference stays visible on the
 * transaction journal, which decides whether the transaction counts as booked.
 *
 * Partners chosen as new are created in the same database transaction.
 */
export async function saveOwnedJournal(ownerId: string, id: string, input: unknown) {
  return saveJournalLines(ownerId, id, input);
}

/** Saves an existing journal, or creates a free journal when id is null. */
async function saveJournalLines(ownerId: string, id: string | null, input: unknown) {
  const read = readJournalInput(input);
  const { description, lines: inputLines, accrualAccounts } = read;
  const journal = id
    ? await prisma.journal.findFirst({
      where: { id, ownerId },
      select: { id: true, accrualOfId: true, transaction: { select: { id: true, bucketId: true } } },
    })
    : { id: null, accrualOfId: null, transaction: null };
  if (!journal) throw new JournalError("Buchungssatz nicht gefunden oder kein Zugriff.");
  if (journal.accrualOfId) throw new JournalError("Diese Abgrenzungsbuchung entsteht aus dem Buchungssatz der Transaktion und wird dort bearbeitet.");
  const transaction = journal.transaction;
  if (!transaction) checkFreeJournal(read);
  return prisma.$transaction(async (tx) => {
    if (transaction) await lockBucket(tx, transaction.bucketId);
    const accounts = await tx.bookingAccount.findMany({ where: { ownerId }, select: postingAccountSelect });
    const allowed = new Map(postingAccountOptions(accounts).map((account) => [account.id, account]));
    inputLines.forEach((line, index) => {
      if (!allowed.has(line.bookingAccountId)) {
        throw new JournalError(`Zeile ${index + 1}: Das Konto ist nicht bebuchbar. Wähle ein aktives Konto ohne Unterkonten, das nicht zu einem Bucket gehört.`);
      }
    });
    const projectIds = [...new Set(inputLines.flatMap((line) => (line.projectId ? [line.projectId] : [])))];
    const ownedProjects = new Set(projectIds.length
      ? (await tx.project.findMany({ where: { ownerId, id: { in: projectIds } }, select: { id: true } })).map((project) => project.id)
      : []);
    inputLines.forEach((line, index) => {
      if (line.projectId && !ownedProjects.has(line.projectId)) throw new JournalError(`Zeile ${index + 1}: Das Projekt wurde nicht gefunden. Bitte wähle es erneut aus.`);
    });
    const partnerIds = await resolvePartnerChoices(tx, ownerId, inputLines.map((line) => line.partner));
    inputLines.forEach((line, index) => {
      if (line.partner && !partnerIds[index]) throw new JournalError(`Zeile ${index + 1}: Der Partner wurde nicht gefunden. Bitte wähle ihn erneut aus.`);
    });
    const journalId = journal.id ?? (await tx.journal.create({ data: { ownerId, date: read.date!, description }, select: { id: true } })).id;
    const occurredAt = transaction
      ? (await tx.transaction.findUniqueOrThrow({ where: { id: transaction.id }, select: { occurredAt: true } })).occurredAt
      : null;
    const paymentDay = occurredAt ? isoDay(occurredAt) : null;

    // Each line becomes one or more pieces; day null means the payment day (or no transaction).
    const pieces = inputLines.flatMap((line, index) => {
      const base = {
        bookingAccountId: line.bookingAccountId, description: line.description, partnerId: partnerIds[index], projectId: line.projectId, position: index + 1,
        spreadFrom: null as Date | null, spreadTo: null as Date | null,
      };
      const onDay = (day: string | null) => (day === paymentDay ? null : day);
      const service = line.service;
      if (!service) return [{ ...base, amount: line.amount, day: null }];
      if (service.kind === "day") return [{ ...base, amount: line.amount, day: onDay(service.day) }];
      return spreadMonthly(toCents(line.amount), service.from, service.to).map((share) => ({
        ...base, amount: fromCents(share.cents), day: onDay(share.day), spreadFrom: monthStart(service.from), spreadTo: monthStart(service.to),
      }));
    });
    const days = new Map<string, typeof pieces>();
    for (const piece of pieces) if (piece.day) days.set(piece.day, [...(days.get(piece.day) ?? []), piece]);
    if (days.size > MAX_SERVICE_DAYS) throw new JournalError(`Ein Buchungssatz kann höchstens ${MAX_SERVICE_DAYS} verschiedene Leistungsdaten haben.`);

    // Clearing amounts per service day, partner and project (in order of first appearance); amounts that cancel out are dropped.
    const groups = [...days].sort(([a], [b]) => a.localeCompare(b)).map(([day, dayPieces]) => {
      const net = dayPieces.reduce((sum, piece) => sum + toCents(piece.amount), 0);
      const byKey = new Map<string, { partnerId: string | null; projectId: string | null; cents: number }>();
      for (const piece of dayPieces) {
        const key = `${piece.partnerId ?? ""}|${piece.projectId ?? ""}`;
        const entry = byKey.get(key) ?? { partnerId: piece.partnerId, projectId: piece.projectId, cents: 0 };
        entry.cents += toCents(piece.amount);
        byKey.set(key, entry);
      }
      const clearings = [...byKey.values()].filter((clearing) => clearing.cents !== 0);
      let accountId: string | null = null;
      if (clearings.length && paymentDay) {
        const accrual = accrualCase(net > 0, day, paymentDay);
        accountId = accrualAccounts[accrual] ?? null;
        const clearing = accountId ? allowed.get(accountId) : undefined;
        if (!clearing || !accrualAccountTypes.includes(clearing.type)) {
          throw new JournalError(`Bitte wähle als Abgrenzungskonto für ${accrualCases[accrual].hint} ein bebuchbares Forderungs-, Anzahlungs- oder Verbindlichkeitskonto.`);
        }
      }
      return { day, pieces: dayPieces, clearings, accountId };
    });

    const line = (piece: (typeof pieces)[number], journalId: string) => ({
      journalId, bookingAccountId: piece.bookingAccountId, amount: piece.amount, description: piece.description, partnerId: piece.partnerId,
      projectId: piece.projectId, position: piece.position, spreadFrom: piece.spreadFrom, spreadTo: piece.spreadTo,
    });
    await tx.journalLine.deleteMany({ where: { journalId, isTransactionLine: false } });
    let position = inputLines.length;
    await tx.journalLine.createMany({
      data: [
        ...pieces.filter((piece) => !piece.day).map((piece) => line(piece, journalId)),
        ...groups.flatMap((group) => group.clearings.map(({ partnerId, projectId, cents }) => ({
          journalId, bookingAccountId: group.accountId!, amount: fromCents(cents), position: ++position, isClearingLine: true, partnerId, projectId,
          description: `Leistung am ${dayFormat.format(utcDay(group.day))}`,
        }))),
      ],
    });

    // Existing accrual journals are reused, matched by day first, so their ids stay stable across saves.
    const existing = await tx.journal.findMany({ where: { accrualOfId: journalId }, orderBy: { number: "asc" }, select: { id: true, date: true } });
    const reuse = new Map<string, { id: string; moved: boolean }>();
    for (const item of existing) if (days.has(isoDay(item.date)) && !reuse.has(isoDay(item.date))) reuse.set(isoDay(item.date), { id: item.id, moved: false });
    const spare = existing.filter((item) => ![...reuse.values()].some((kept) => kept.id === item.id));
    for (const group of groups) {
      if (reuse.has(group.day) || !spare.length) continue;
      reuse.set(group.day, { id: spare.shift()!.id, moved: true });
    }
    if (spare.length) await tx.journal.deleteMany({ where: { id: { in: spare.map((item) => item.id) } } });
    const reused = [...reuse.values()].map((item) => item.id);
    if (reused.length) {
      await tx.journal.updateMany({ where: { id: { in: reused } }, data: { description } });
      await tx.journalLine.deleteMany({ where: { journalId: { in: reused } } });
    }
    for (const group of groups) {
      const kept = reuse.get(group.day);
      if (kept?.moved) await tx.journal.update({ where: { id: kept.id }, data: { date: utcDay(group.day) } });
      const accrualId = kept?.id
        ?? (await tx.journal.create({ data: { ownerId, accrualOfId: journalId, date: utcDay(group.day), description }, select: { id: true } })).id;
      let accrualPosition = inputLines.length;
      await tx.journalLine.createMany({
        data: [
          ...group.pieces.map((piece) => line(piece, accrualId)),
          ...group.clearings.map(({ partnerId, projectId, cents }) => ({
            journalId: accrualId, bookingAccountId: group.accountId!, amount: fromCents(-cents), position: ++accrualPosition, isClearingLine: true, partnerId, projectId,
            description: `Zahlung am ${dayFormat.format(occurredAt!)}`,
          })),
        ],
      });
    }
    return tx.journal.update({ where: { id: journalId }, data: { description, ...(transaction ? {} : { date: read.date! }) }, select: { id: true } });
  }, { timeout: 30_000 });
}

/** Discards a journal together with its accrual journals; the transaction of a transaction journal is unbooked again. */
export async function deleteOwnedJournal(ownerId: string, id: string) {
  const journal = await prisma.journal.findFirst({ where: { id, ownerId }, select: { accrualOfId: true } });
  if (!journal) throw new JournalError("Buchungssatz nicht gefunden oder kein Zugriff.");
  if (journal.accrualOfId) throw new JournalError("Diese Abgrenzungsbuchung entsteht aus dem Buchungssatz der Transaktion und wird dort verworfen.");
  const { count } = await prisma.journal.deleteMany({ where: { id, ownerId, accrualOfId: null } });
  if (!count) throw new JournalError("Buchungssatz nicht gefunden oder kein Zugriff.");
}
