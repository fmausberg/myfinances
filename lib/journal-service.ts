import "server-only";
import { prisma } from "@/lib/prisma";
import { parseAmount } from "@/lib/csv-import";
import { lockBucket } from "@/lib/balance-service";
import { postingAccountOptions, postingAccountSelect } from "@/lib/journal";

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

export type JournalLineInput = { accountId: string; debit: string; credit: string; description: string };
export type JournalInput = { description: string; lines: JournalLineInput[] };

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
    return { accountId: text(raw.accountId), debit: text(raw.debit), credit: text(raw.credit), description: text(raw.description) };
  }).filter((line) => line.accountId || line.debit || line.credit || line.description);
  if (rows.length > MAX_LINES) throw new JournalError(`Ein Buchungssatz kann höchstens ${MAX_LINES} Gegenbuchungen enthalten.`);
  const lines = rows.map((line, index) => {
    const row = index + 1;
    if (!line.accountId) throw new JournalError(`Zeile ${row}: Bitte wähle ein Konto.`);
    if (line.debit && line.credit) throw new JournalError(`Zeile ${row}: Bitte trage den Betrag entweder im Soll oder im Haben ein.`);
    if (!line.debit && !line.credit) throw new JournalError(`Zeile ${row}: Bitte gib einen Betrag im Soll oder im Haben an.`);
    const amount = line.debit ? readAmount(line.debit, row) : "-" + readAmount(line.credit, row);
    return { bookingAccountId: line.accountId, amount, description: line.description.slice(0, 200) || null };
  });
  return { description: text(value.description).slice(0, 1000) || null, lines };
}

/**
 * Replaces the counter lines of a journal. The transaction line is never touched.
 * Unbalanced journals may be saved; they stay open until Soll equals Haben.
 */
export async function saveOwnedJournal(ownerId: string, id: string, input: unknown) {
  const { description, lines } = readJournalInput(input);
  const journal = await prisma.journal.findFirst({ where: { id, ownerId }, select: { id: true, transaction: { select: { bucketId: true } } } });
  if (!journal) throw new JournalError("Buchungssatz nicht gefunden oder kein Zugriff.");
  return prisma.$transaction(async (tx) => {
    if (journal.transaction) await lockBucket(tx, journal.transaction.bucketId);
    const accounts = await tx.bookingAccount.findMany({ where: { ownerId }, select: postingAccountSelect });
    const allowed = new Set(postingAccountOptions(accounts).map((account) => account.id));
    lines.forEach((line, index) => {
      if (!allowed.has(line.bookingAccountId)) {
        throw new JournalError(`Zeile ${index + 1}: Das Konto ist nicht bebuchbar. Wähle ein aktives Konto ohne Unterkonten, das nicht zu einem Bucket gehört.`);
      }
    });
    await tx.journalLine.deleteMany({ where: { journalId: journal.id, isTransactionLine: false } });
    await tx.journalLine.createMany({ data: lines.map((line, index) => ({ ...line, journalId: journal.id, position: index + 1 })) });
    return tx.journal.update({ where: { id: journal.id }, data: { description }, select: { id: true } });
  });
}

/** Discards a journal; its transaction is unbooked again. */
export async function deleteOwnedJournal(ownerId: string, id: string) {
  const { count } = await prisma.journal.deleteMany({ where: { id, ownerId } });
  if (!count) throw new JournalError("Buchungssatz nicht gefunden oder kein Zugriff.");
}
