import "server-only";
import { Prisma } from "@/generated/prisma/client";
import { prisma } from "@/lib/prisma";
import { withBalanceRecalculation } from "@/lib/balance-service";

/**
 * Abgleich (reconciliation): a booking entered by hand before the bank row
 * arrives is merged with that row instead of being kept twice. The manual
 * booking survives with its id, journal (and everything hanging off it) and
 * partner; the bank decides amount, dates and the raw data. Its own
 * description wins over the bank's Verwendungszweck, which stays in importData.
 * Shared by the CSV import, the manual merge on the detail page and later APIs.
 */

export class MergeError extends Error {}

/** Bank rows are matched to manual bookings at most this many days apart. */
export const MATCH_WINDOW_DAYS = 5;
const DAY_MS = 24 * 60 * 60 * 1000;

/** Values of the manual booking before the merge, restored when the import is undone. */
export type ManualSnapshot = {
  occurredAt: string;
  amount: string;
  description: string | null;
  reference: string | null;
  counterpartyName: string | null;
};

/** The bank side of a merge: an imported row, or a CSV row about to be imported. */
export type BankValues = {
  source: "FILE_IMPORT" | "API_IMPORT";
  externalId: string | null;
  importId: string | null;
  importData: Prisma.InputJsonValue | null;
  amount: Prisma.Decimal | string;
  occurredAt: Date;
  valueDate: Date | null;
  counterpartyName: string | null;
  description: string | null;
  reference: string | null;
  counterpartyId?: string | null;
};

export const MANUAL_FIELDS = {
  id: true, bucketId: true, source: true, mergedAt: true, amount: true, occurredAt: true,
  description: true, reference: true, counterpartyName: true, counterpartyId: true,
} as const;
type ManualRow = Prisma.TransactionGetPayload<{ select: typeof MANUAL_FIELDS }>;

const startOfDay = (date: Date) => new Date(Math.floor(date.getTime() / DAY_MS) * DAY_MS);

/** Whole days between two bookings (bookings may carry a time of day). */
export function dayDistance(a: Date, b: Date) {
  return Math.abs(startOfDay(a).getTime() - startOfDay(b).getTime()) / DAY_MS;
}

/** occurredAt range of the bookings within the match window around the given dates. */
export function matchRange(from: Date, to: Date = from) {
  return { gte: new Date(startOfDay(from).getTime() - MATCH_WINDOW_DAYS * DAY_MS), lt: new Date(startOfDay(to).getTime() + (MATCH_WINDOW_DAYS + 1) * DAY_MS) };
}

/** A manual booking still waiting for its bank row. */
export const UNMATCHED_MANUAL = { source: "MANUAL", mergedAt: null } as const;

/**
 * Writes the bank values into the manual booking. The caller holds the bucket
 * lock and recalculates balances and journals afterwards.
 */
export async function absorbBankValues(tx: Prisma.TransactionClient, manual: ManualRow, bank: BankValues) {
  const snapshot: ManualSnapshot = {
    occurredAt: manual.occurredAt.toISOString(), amount: manual.amount.toFixed(2),
    description: manual.description, reference: manual.reference, counterpartyName: manual.counterpartyName,
  };
  // The guard makes a booking that was merged or changed meanwhile fail instead of being merged twice.
  const { count } = await tx.transaction.updateMany({
    where: { id: manual.id, ...UNMATCHED_MANUAL },
    data: {
      source: bank.source, externalId: bank.externalId, importId: bank.importId, importData: bank.importData ?? Prisma.DbNull,
      amount: bank.amount, occurredAt: bank.occurredAt, valueDate: bank.valueDate,
      description: manual.description ?? bank.description,
      reference: bank.reference ?? manual.reference,
      counterpartyName: bank.counterpartyName ?? manual.counterpartyName,
      counterpartyId: manual.counterpartyId ?? bank.counterpartyId ?? null,
      mergedAt: new Date(), manualData: snapshot,
    },
  });
  if (count !== 1) throw new MergeError("Die manuelle Buchung wurde inzwischen geändert oder bereits abgeglichen. Bitte lade die Seite neu.");
}

/**
 * Turns merged bookings of an import back into manual ones (used when the
 * import is undone). Journal and partner stay; bank values are dropped.
 */
export async function restoreManualBookings(tx: Prisma.TransactionClient, where: Prisma.TransactionWhereInput) {
  const merged = await tx.transaction.findMany({ where: { ...where, mergedAt: { not: null } }, select: { id: true, manualData: true } });
  for (const { id, manualData } of merged) {
    const snapshot = manualData as ManualSnapshot | null;
    await tx.transaction.update({
      where: { id },
      data: {
        source: "MANUAL", externalId: null, importId: null, importData: Prisma.DbNull, valueDate: null,
        mergedAt: null, manualData: Prisma.DbNull,
        ...(snapshot ? {
          occurredAt: new Date(snapshot.occurredAt), amount: snapshot.amount, description: snapshot.description,
          reference: snapshot.reference, counterpartyName: snapshot.counterpartyName,
        } : {}),
      },
    });
  }
  return merged.length;
}

export type MergeCandidate = {
  id: string;
  number: number;
  occurredAt: Date;
  amount: Prisma.Decimal;
  description: string | null;
  counterpartyName: string | null;
  source: "MANUAL" | "FILE_IMPORT" | "API_IMPORT" | "BALANCE_ADJUSTMENT";
  journal: { id: string; lines: { amount: Prisma.Decimal; isTransactionLine: boolean }[] } | null;
  sameAmount: boolean;
};

/** Whether a booking can take part in a merge, and on which side. */
function side(transaction: { source: string; mergedAt: Date | null }) {
  if (transaction.mergedAt) return null;
  if (transaction.source === "MANUAL") return "manual" as const;
  if (transaction.source === "FILE_IMPORT" || transaction.source === "API_IMPORT") return "bank" as const;
  return null;
}

/**
 * Bookings of the same bucket the given one could be merged with: the other
 * side (manual ↔ imported) within the match window, same amount first.
 */
export async function findMergeCandidates(ownerId: string, transactionId: string): Promise<MergeCandidate[]> {
  const transaction = await prisma.transaction.findFirst({
    where: { id: transactionId, bucket: { ownerId } },
    select: { bucketId: true, source: true, mergedAt: true, occurredAt: true, amount: true },
  });
  const own = transaction && side(transaction);
  if (!transaction || !own) return [];
  const rows = await prisma.transaction.findMany({
    where: {
      bucketId: transaction.bucketId, id: { not: transactionId }, occurredAt: matchRange(transaction.occurredAt),
      ...(own === "manual" ? { source: { in: ["FILE_IMPORT", "API_IMPORT"] }, mergedAt: null } : UNMATCHED_MANUAL),
    },
    select: {
      id: true, number: true, occurredAt: true, amount: true, description: true, counterpartyName: true, source: true,
      journal: { select: { id: true, lines: { select: { amount: true, isTransactionLine: true } } } },
    },
    take: 200,
  });
  return rows
    .map((row) => ({ ...row, sameAmount: row.amount.equals(transaction.amount) }))
    .sort((a, b) => Number(b.sameAmount) - Number(a.sameAmount)
      || dayDistance(a.occurredAt, transaction.occurredAt) - dayDistance(b.occurredAt, transaction.occurredAt)
      || a.number - b.number)
    .slice(0, 30);
}

/**
 * Merges a manual booking with an imported one of the same bucket, in either
 * order. When both have a journal, keepJournal ("manual" or "bank") says which
 * survives; the other is deleted. The imported row is removed, its values move
 * into the manual booking.
 */
export async function mergeOwnedTransactions(ownerId: string, firstId: string, secondId: string, keepJournal?: unknown) {
  if (typeof firstId !== "string" || typeof secondId !== "string" || firstId === secondId) throw new MergeError("Bitte wähle zwei verschiedene Buchungen.");
  const first = await prisma.transaction.findFirst({ where: { id: firstId, bucket: { ownerId } }, select: { bucketId: true } });
  if (!first) throw new MergeError("Buchung nicht gefunden oder kein Zugriff.");

  return withBalanceRecalculation(first.bucketId, async (tx) => {
    // Read again under the bucket lock, so nothing merged or changed meanwhile slips through.
    const rows = await tx.transaction.findMany({
      where: { id: { in: [firstId, secondId] }, bucket: { ownerId } },
      select: {
        ...MANUAL_FIELDS, externalId: true, importId: true, importData: true, valueDate: true,
        journal: { select: { id: true } },
      },
    });
    if (rows.length !== 2) throw new MergeError("Buchung nicht gefunden oder kein Zugriff.");
    const manual = rows.find((row) => side(row) === "manual");
    const imported = rows.find((row) => side(row) === "bank");
    if (!manual || !imported) throw new MergeError("Zusammenführen geht nur mit einer manuellen und einer importierten Buchung, die beide noch nicht abgeglichen sind.");
    if (manual.bucketId !== imported.bucketId) throw new MergeError("Beide Buchungen müssen im selben Bucket liegen.");
    if (dayDistance(manual.occurredAt, imported.occurredAt) > MATCH_WINDOW_DAYS) throw new MergeError(`Die Buchungen liegen mehr als ${MATCH_WINDOW_DAYS} Tage auseinander.`);
    let keep: "manual" | "bank" = imported.journal && !manual.journal ? "bank" : "manual";
    if (manual.journal && imported.journal) {
      if (keepJournal !== "manual" && keepJournal !== "bank") throw new MergeError("Beide Buchungen haben einen Buchungssatz. Bitte wähle, welcher erhalten bleibt.");
      keep = keepJournal;
    }
    if (keep === "bank" && imported.journal) {
      // Journal.transactionId is unique: the manual journal must go before the bank one moves over.
      await tx.journal.deleteMany({ where: { transactionId: manual.id } });
      await tx.journal.update({ where: { id: imported.journal.id }, data: { transactionId: manual.id } });
    }
    // Deleting first frees the bank's externalId for the manual booking; a journal still attached goes with it.
    await tx.transaction.delete({ where: { id: imported.id } });
    await absorbBankValues(tx, manual, {
      source: imported.source as BankValues["source"],
      externalId: imported.externalId, importId: imported.importId,
      importData: (imported.importData ?? null) as Prisma.InputJsonValue | null,
      amount: imported.amount, occurredAt: imported.occurredAt, valueDate: imported.valueDate,
      counterpartyName: imported.counterpartyName, description: imported.description, reference: imported.reference,
      counterpartyId: imported.counterpartyId,
    });
    return { id: manual.id };
  });
}
