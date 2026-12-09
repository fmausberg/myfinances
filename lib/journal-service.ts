import "server-only";
import { prisma } from "@/lib/prisma";
import { parseAmount, parseDate } from "@/lib/csv-import";
import { lockBucket } from "@/lib/balance-service";
import { accrualAccountTypes, fromCents, postingAccountOptions, postingAccountSelect, toCents } from "@/lib/journal";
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

export type JournalLineInput = { accountId: string; debit: string; credit: string; description: string; partner?: PartnerChoice };
/** Abweichendes Leistungsdatum: service day ("YYYY-MM-DD") and clearing account. */
export type JournalAccrualInput = { date: string; accountId: string };
export type JournalInput = { description: string; lines: JournalLineInput[]; accrual?: JournalAccrualInput | null };

const dayFormat = new Intl.DateTimeFormat("de-DE", { dateStyle: "medium", timeZone: "UTC" });
const isoDay = (date: Date) => date.toISOString().slice(0, 10);

const text = (value: unknown) => (typeof value === "string" ? value.trim() : "");

function readAmount(raw: string, row: number) {
  if (/[+-]/.test(raw)) throw new JournalError(`Zeile ${row}: Bitte gib Beträge ohne Vorzeichen an und nutze die Spalte Soll oder Haben.`);
  const amount = parseAmount(raw, raw.includes(",") ? "," : ".");
  if (amount === null) throw new JournalError(`Zeile ${row}: Bitte gib den Betrag als Zahl mit höchstens zwei Nachkommastellen an, z. B. 12,50.`);
  if (!/[1-9]/.test(amount)) throw new JournalError(`Zeile ${row}: Der Betrag darf nicht 0 sein.`);
  return amount;
}

/** Validates the editor payload. Completely empty rows are ignored. */
export function readJournalInput(input: unknown) {
  const value = (input ?? {}) as Partial<Record<keyof JournalInput, unknown>>;
  if (!Array.isArray(value.lines)) throw new JournalError("Ungültige Buchungszeilen.");
  const rows = value.lines.map((line: unknown) => {
    const raw = (line ?? {}) as Partial<Record<keyof JournalLineInput, unknown>>;
    return { accountId: text(raw.accountId), debit: text(raw.debit), credit: text(raw.credit), description: text(raw.description), partner: readPartnerChoice(raw.partner) };
  }).filter((line) => line.accountId || line.debit || line.credit || line.description);
  if (rows.length > MAX_LINES) throw new JournalError(`Ein Buchungssatz kann höchstens ${MAX_LINES} Gegenbuchungen enthalten.`);
  const lines = rows.map((line, index) => {
    const row = index + 1;
    if (!line.accountId) throw new JournalError(`Zeile ${row}: Bitte wähle ein Konto.`);
    if (line.debit && line.credit) throw new JournalError(`Zeile ${row}: Bitte trage den Betrag entweder im Soll oder im Haben ein.`);
    if (!line.debit && !line.credit) throw new JournalError(`Zeile ${row}: Bitte gib einen Betrag im Soll oder im Haben an.`);
    const amount = line.debit ? readAmount(line.debit, row) : "-" + readAmount(line.credit, row);
    if (line.partner === undefined) throw new JournalError(`Zeile ${row}: Ungültiger Partner.`);
    return { bookingAccountId: line.accountId, amount, description: line.description.slice(0, 200) || null, partner: line.partner };
  });
  return { description: text(value.description).slice(0, 1000) || null, lines, accrual: readAccrual(value.accrual) };
}

function readAccrual(input: unknown) {
  if (input === null || input === undefined) return null;
  const raw = input as Partial<Record<keyof JournalAccrualInput, unknown>>;
  const date = parseDate(text(raw.date), "YYYY-MM-DD");
  if (!date) throw new JournalError("Bitte gib ein gültiges Leistungsdatum an.");
  const accountId = text(raw.accountId);
  if (!accountId) throw new JournalError("Bitte wähle ein Abgrenzungskonto für das abweichende Leistungsdatum.");
  return { date, accountId };
}

/**
 * Replaces the counter lines of a journal. The transaction line is never touched.
 * Unbalanced journals may be saved; they stay open until Soll equals Haben.
 *
 * With an accrual (abweichendes Leistungsdatum) the counter lines are booked in
 * an accrual journal on the service date against the clearing account; the
 * transaction journal books the clearing account against the bucket on the
 * payment date. Both clearing lines carry the sum of the counter lines, so the
 * accrual journal is always balanced and any difference stays visible on the
 * transaction journal, which decides whether the transaction counts as booked.
 * The clearing lines are split by the partners of the counter lines, so open
 * receivables and liabilities stay attributable to whom they are owed by or to.
 *
 * Partners chosen as new are created in the same database transaction.
 */
export async function saveOwnedJournal(ownerId: string, id: string, input: unknown) {
  const { description, lines: inputLines, accrual } = readJournalInput(input);
  const journal = await prisma.journal.findFirst({
    where: { id, ownerId },
    select: { id: true, accrualOfId: true, transaction: { select: { id: true, bucketId: true } } },
  });
  if (!journal) throw new JournalError("Buchungssatz nicht gefunden oder kein Zugriff.");
  if (journal.accrualOfId) throw new JournalError("Diese Abgrenzungsbuchung entsteht aus dem Buchungssatz der Transaktion und wird dort bearbeitet.");
  const transaction = journal.transaction;
  if (accrual && !transaction) throw new JournalError("Ein abweichendes Leistungsdatum ist nur im Buchungssatz einer Transaktion möglich.");
  return prisma.$transaction(async (tx) => {
    if (transaction) await lockBucket(tx, transaction.bucketId);
    const accounts = await tx.bookingAccount.findMany({ where: { ownerId }, select: postingAccountSelect });
    const allowed = new Map(postingAccountOptions(accounts).map((account) => [account.id, account]));
    inputLines.forEach((line, index) => {
      if (!allowed.has(line.bookingAccountId)) {
        throw new JournalError(`Zeile ${index + 1}: Das Konto ist nicht bebuchbar. Wähle ein aktives Konto ohne Unterkonten, das nicht zu einem Bucket gehört.`);
      }
    });
    const partnerIds = await resolvePartnerChoices(tx, ownerId, inputLines.map((line) => line.partner));
    const lines = inputLines.map(({ partner, ...line }, index) => {
      if (partner && !partnerIds[index]) throw new JournalError(`Zeile ${index + 1}: Der Partner wurde nicht gefunden. Bitte wähle ihn erneut aus.`);
      return { ...line, partnerId: partnerIds[index] };
    });
    const existing = await tx.journal.findMany({ where: { accrualOfId: journal.id }, orderBy: { number: "asc" }, select: { id: true } });
    await tx.journalLine.deleteMany({ where: { journalId: journal.id, isTransactionLine: false } });

    if (!accrual || !transaction) {
      if (existing.length) await tx.journal.deleteMany({ where: { accrualOfId: journal.id } });
      await tx.journalLine.createMany({ data: lines.map((line, index) => ({ ...line, journalId: journal.id, position: index + 1 })) });
      return tx.journal.update({ where: { id: journal.id }, data: { description }, select: { id: true } });
    }

    const clearing = allowed.get(accrual.accountId);
    if (!clearing || !accrualAccountTypes.includes(clearing.type)) {
      throw new JournalError("Das Abgrenzungskonto muss ein bebuchbares Forderungs-, Anzahlungs- oder Verbindlichkeitskonto sein.");
    }
    if (!lines.length) throw new JournalError("Bitte erfasse mindestens eine Gegenbuchung, die dem Leistungsdatum zugeordnet wird.");
    const total = lines.reduce((sum, line) => sum + toCents(line.amount), 0);
    if (total === 0) throw new JournalError("Die Gegenbuchungen heben sich auf, es gibt nichts abzugrenzen.");
    // One clearing amount per partner (in order of first appearance); amounts that cancel out are dropped.
    const byPartner = new Map<string | null, number>();
    for (const line of lines) byPartner.set(line.partnerId, (byPartner.get(line.partnerId) ?? 0) + toCents(line.amount));
    const clearings = [...byPartner].filter(([, cents]) => cents !== 0);
    const { occurredAt } = await tx.transaction.findUniqueOrThrow({ where: { id: transaction.id }, select: { occurredAt: true } });
    if (isoDay(accrual.date) === isoDay(occurredAt)) {
      throw new JournalError("Das Leistungsdatum entspricht dem Zahlungsdatum. Entferne den Haken bei „Abweichendes Leistungsdatum“.");
    }

    await tx.journalLine.createMany({
      data: clearings.map(([partnerId, cents], index) => ({
        journalId: journal.id, bookingAccountId: clearing.id, amount: fromCents(cents), position: index + 1, isClearingLine: true, partnerId,
        description: `Leistung am ${dayFormat.format(accrual.date)}`,
      })),
    });
    // Keeps the id of an existing accrual journal stable across saves.
    const [keep, ...surplus] = existing;
    if (surplus.length) await tx.journal.deleteMany({ where: { id: { in: surplus.map((item) => item.id) } } });
    const accrualJournal = keep
      ? await tx.journal.update({ where: { id: keep.id }, data: { date: accrual.date, description }, select: { id: true } })
      : await tx.journal.create({ data: { ownerId, accrualOfId: journal.id, date: accrual.date, description }, select: { id: true } });
    await tx.journalLine.deleteMany({ where: { journalId: accrualJournal.id } });
    await tx.journalLine.createMany({
      data: [
        ...lines.map((line, index) => ({ ...line, journalId: accrualJournal.id, position: index + 1 })),
        ...clearings.map(([partnerId, cents], index) => ({
          journalId: accrualJournal.id, bookingAccountId: clearing.id, amount: fromCents(-cents), position: lines.length + index + 1, isClearingLine: true, partnerId,
          description: `Zahlung am ${dayFormat.format(occurredAt)}`,
        })),
      ],
    });
    return tx.journal.update({ where: { id: journal.id }, data: { description }, select: { id: true } });
  });
}

/** Discards a journal together with its accrual journals; its transaction is unbooked again. */
export async function deleteOwnedJournal(ownerId: string, id: string) {
  const journal = await prisma.journal.findFirst({ where: { id, ownerId }, select: { accrualOfId: true } });
  if (!journal) throw new JournalError("Buchungssatz nicht gefunden oder kein Zugriff.");
  if (journal.accrualOfId) throw new JournalError("Diese Abgrenzungsbuchung entsteht aus dem Buchungssatz der Transaktion und wird dort verworfen.");
  const { count } = await prisma.journal.deleteMany({ where: { id, ownerId, accrualOfId: null } });
  if (!count) throw new JournalError("Buchungssatz nicht gefunden oder kein Zugriff.");
}
