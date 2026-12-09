import "server-only";
import { Prisma } from "@/generated/prisma/client";
import { prisma } from "@/lib/prisma";
import { parseAmount, parseDate } from "@/lib/csv-import";

export class BalanceError extends Error {}

const DAY_MS = 24 * 60 * 60 * 1000;
const day = new Intl.DateTimeFormat("de-DE", { dateStyle: "medium", timeZone: "UTC" });
const REGULAR = { not: "BALANCE_ADJUSTMENT" } as const;

/** Serializes all balance-relevant writes of one bucket (imports, checkpoints, bookings). */
export async function lockBucket(tx: Prisma.TransactionClient, bucketId: string) {
  await tx.$executeRaw`SELECT pg_advisory_xact_lock(hashtext(${"bucket-balance:" + bucketId}))`;
}

/**
 * The bookings counted towards a checkpoint: all days after the previous
 * checkpoint's day up to and including the checkpoint's day. Bookings may carry
 * a time of day, so the bounds are whole days rather than the midnight dates.
 */
export function checkpointRange(previous: Date | null | undefined, checkpoint: Date) {
  return { gte: previous ? new Date(previous.getTime() + DAY_MS) : undefined, lt: new Date(checkpoint.getTime() + DAY_MS) };
}

/**
 * Recomputes every adjustment booking of a bucket. Must run inside the same
 * database transaction as any change to the bucket's bookings or checkpoints.
 *
 *   adjustment(k) = balance(k) - balance(k-1) - Σ regular bookings in (date(k-1), date(k)]
 *
 * Checkpoints are end-of-day balances, so a booking dated on the checkpoint day
 * belongs before it. For the first checkpoint balance(0) = 0 and the interval is
 * open at the start, which turns its adjustment into the opening balance; that
 * booking is dated the day before the earliest regular booking, so the running
 * balance is right from the very first booking. Because each adjustment is
 * anchored to its predecessor's stated balance, a changed booking only ever
 * changes the adjustment of the next checkpoint after it.
 */
export async function recalculateBalances(tx: Prisma.TransactionClient, bucketId: string) {
  const checkpoints = await tx.balanceCheckpoint.findMany({
    where: { bucketId },
    orderBy: { date: "asc" },
    select: { date: true, balance: true, adjustmentId: true },
  });
  let previous: (typeof checkpoints)[number] | null = null;
  for (const checkpoint of checkpoints) {
    const { _sum } = await tx.transaction.aggregate({
      where: { bucketId, source: REGULAR, occurredAt: checkpointRange(previous?.date, checkpoint.date) },
      _sum: { amount: true },
    });
    const regular = _sum.amount ?? new Prisma.Decimal(0);
    const amount = checkpoint.balance.minus(previous?.balance ?? 0).minus(regular);
    let occurredAt = checkpoint.date;
    let description = `Saldodifferenz zum ${day.format(checkpoint.date)}`;
    if (!previous) {
      const earliest = await tx.transaction.findFirst({
        where: { bucketId, source: REGULAR, occurredAt: checkpointRange(null, checkpoint.date) },
        orderBy: { occurredAt: "asc" },
        select: { occurredAt: true },
      });
      // Midnight of the day before, also when the earliest booking has a time of day.
      occurredAt = new Date(Math.floor((earliest?.occurredAt ?? checkpoint.date).getTime() / DAY_MS) * DAY_MS - DAY_MS);
      description = `Anfangsbestand (berechnet aus Saldo vom ${day.format(checkpoint.date)})`;
    }
    await tx.transaction.update({ where: { id: checkpoint.adjustmentId }, data: { amount, occurredAt, description } });
    previous = checkpoint;
  }
}

/**
 * Keeps the transaction line and date of every journal in the bucket equal to its
 * transaction. Counter lines are left alone, so a changed amount leaves the
 * journal open (unbalanced) until the user rebooks it.
 */
export async function syncTransactionJournals(tx: Prisma.TransactionClient, bucketId: string) {
  await tx.$executeRaw`
    UPDATE "JournalLine" AS l SET "amount" = t."amount", "updatedAt" = now()
    FROM "Journal" AS j JOIN "Transaction" AS t ON t."id" = j."transactionId"
    WHERE l."journalId" = j."id" AND l."isTransactionLine" AND t."bucketId" = ${bucketId} AND l."amount" <> t."amount"`;
  await tx.$executeRaw`
    UPDATE "Journal" AS j SET "date" = t."occurredAt", "updatedAt" = now()
    FROM "Transaction" AS t
    WHERE t."id" = j."transactionId" AND t."bucketId" = ${bucketId} AND j."date" <> t."occurredAt"`;
}

/** Runs work with the bucket lock held and recalculates afterwards, all in one transaction. */
export async function withBalanceRecalculation<T>(bucketId: string, work: (tx: Prisma.TransactionClient) => Promise<T>) {
  return prisma.$transaction(async (tx) => {
    await lockBucket(tx, bucketId);
    const result = await work(tx);
    await recalculateBalances(tx, bucketId);
    await syncTransactionJournals(tx, bucketId);
    return result;
  }, { timeout: 60000 });
}

function read(form: FormData, key: string) {
  const value = form.get(key);
  return typeof value === "string" ? value.trim() : "";
}

function readCheckpoint(form: FormData) {
  const date = parseDate(read(form, "date"), "YYYY-MM-DD");
  if (!date) throw new BalanceError("Bitte gib ein gültiges Datum an.");
  const rawBalance = read(form, "balance");
  const balance = parseAmount(rawBalance, rawBalance.includes(",") ? "," : ".");
  if (balance === null) throw new BalanceError("Bitte gib den Saldo als Zahl mit höchstens zwei Nachkommastellen an, z. B. 115,00.");
  return { date, balance, note: read(form, "note").slice(0, 1000) || null };
}

async function ownedCheckpoint(ownerId: string, id: string) {
  const checkpoint = await prisma.balanceCheckpoint.findFirst({
    where: { id, bucket: { ownerId } },
    select: { id: true, bucketId: true, adjustmentId: true },
  });
  if (!checkpoint) throw new BalanceError("Saldo nicht gefunden oder kein Zugriff.");
  return checkpoint;
}

function duplicateDate(error: unknown): never {
  if (error instanceof Prisma.PrismaClientKnownRequestError && error.code === "P2002") {
    throw new BalanceError("Für diesen Tag gibt es in diesem Bucket bereits einen Saldo. Bearbeite stattdessen den bestehenden.");
  }
  throw error;
}

export async function createOwnedCheckpoint(ownerId: string, form: FormData) {
  const bucketId = read(form, "bucketId");
  const { date, balance, note } = readCheckpoint(form);
  const bucket = await prisma.bucket.findFirst({ where: { id: bucketId, ownerId, bookingAccount: { ownerId } }, select: { id: true } });
  if (!bucket) throw new BalanceError("Bucket nicht gefunden oder kein Zugriff.");
  return withBalanceRecalculation(bucket.id, async (tx) => {
    const adjustment = await tx.transaction.create({
      data: { bucketId: bucket.id, amount: 0, occurredAt: date, source: "BALANCE_ADJUSTMENT" },
      select: { id: true },
    });
    return tx.balanceCheckpoint.create({
      data: { bucketId: bucket.id, date, balance, note, adjustmentId: adjustment.id },
      select: { id: true, adjustmentId: true },
    });
  }).catch(duplicateDate);
}

export async function updateOwnedCheckpoint(ownerId: string, id: string, form: FormData) {
  const { date, balance, note } = readCheckpoint(form);
  const checkpoint = await ownedCheckpoint(ownerId, id);
  return withBalanceRecalculation(checkpoint.bucketId, (tx) =>
    tx.balanceCheckpoint.update({ where: { id: checkpoint.id }, data: { date, balance, note } }),
  ).catch(duplicateDate);
}

export async function deleteOwnedCheckpoint(ownerId: string, id: string) {
  const checkpoint = await ownedCheckpoint(ownerId, id);
  return withBalanceRecalculation(checkpoint.bucketId, async (tx) => {
    await tx.balanceCheckpoint.delete({ where: { id: checkpoint.id } });
    await tx.transaction.delete({ where: { id: checkpoint.adjustmentId } });
  });
}
