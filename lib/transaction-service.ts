import "server-only";
import type { Prisma } from "@/generated/prisma/client";
import { prisma } from "@/lib/prisma";
import { parseAmount, parseDate } from "@/lib/csv-import";
import { withBalanceRecalculation } from "@/lib/balance-service";
import { readPartnerChoice, type PartnerChoice } from "@/lib/partner-choice";
import { resolvePartnerChoices } from "@/lib/partner-service";

/** Validation or access error whose message can be shown to the user as is. */
export class TransactionError extends Error {}

function read(form: FormData, key: string) {
  const value = form.get(key);
  return typeof value === "string" ? value.trim() : "";
}

/**
 * Reads the fields of a manual booking. The amount is entered without sign;
 * the direction ("out" = Ausgabe, "in" = Einnahme) decides the sign.
 */
function readTransaction(form: FormData) {
  const date = parseDate(read(form, "date"), "YYYY-MM-DD");
  if (!date) throw new TransactionError("Bitte gib ein gültiges Datum an.");
  const direction = read(form, "direction");
  if (direction !== "in" && direction !== "out") throw new TransactionError("Bitte wähle Ausgabe oder Einnahme.");
  const rawAmount = read(form, "amount");
  if (/^[+-]|[+-]$/.test(rawAmount)) throw new TransactionError("Bitte gib den Betrag ohne Vorzeichen an und wähle Ausgabe oder Einnahme.");
  const amount = parseAmount(rawAmount, rawAmount.includes(",") ? "," : ".");
  if (amount === null) throw new TransactionError("Bitte gib den Betrag als Zahl mit höchstens zwei Nachkommastellen an, z. B. 12,50.");
  if (!/[1-9]/.test(amount)) throw new TransactionError("Der Betrag darf nicht 0 sein.");
  let partner: unknown = null;
  try {
    partner = JSON.parse(read(form, "partner") || "null");
  } catch {
    partner = undefined;
  }
  const choice = readPartnerChoice(partner);
  if (choice === undefined) throw new TransactionError("Ungültiger Partner.");
  return {
    partner: choice,
    data: {
      occurredAt: date,
      amount: direction === "out" ? "-" + amount : amount,
      description: read(form, "description").slice(0, 1000) || null,
      reference: read(form, "reference").slice(0, 200) || null,
    },
  };
}

/**
 * Resolves the partner chosen for a manual booking (a new one is created) and
 * returns it with its name, which a manual booking shows as its partner name.
 */
async function resolveCounterparty(tx: Prisma.TransactionClient, ownerId: string, choice: PartnerChoice) {
  if (!choice) return null;
  const [id] = await resolvePartnerChoices(tx, ownerId, [choice]);
  const partner = id ? await tx.partner.findUnique({ where: { id }, select: { id: true, name: true } }) : null;
  if (!partner) throw new TransactionError("Der Partner wurde nicht gefunden. Bitte wähle ihn erneut aus.");
  return partner;
}

async function ownedManualTransaction(ownerId: string, id: string) {
  const transaction = await prisma.transaction.findFirst({
    where: { id, bucket: { ownerId } },
    select: { id: true, bucketId: true, source: true, counterpartyName: true, counterpartyId: true },
  });
  if (!transaction) throw new TransactionError("Buchung nicht gefunden oder kein Zugriff.");
  if (transaction.source !== "MANUAL") throw new TransactionError("Nur manuell erfasste Buchungen können bearbeitet oder gelöscht werden.");
  return transaction;
}

export async function createOwnedTransaction(ownerId: string, form: FormData) {
  const bucketId = read(form, "bucketId");
  const { data, partner } = readTransaction(form);
  const bucket = await prisma.bucket.findFirst({
    where: { id: bucketId, ownerId, bookingAccount: { ownerId } },
    select: { id: true, bookingAccount: { select: { isArchived: true } } },
  });
  if (!bucket) throw new TransactionError("Bucket nicht gefunden oder kein Zugriff.");
  if (bucket.bookingAccount.isArchived) throw new TransactionError("In archivierte Buckets kann nicht gebucht werden.");
  return withBalanceRecalculation(bucket.id, async (tx) => {
    const counterparty = await resolveCounterparty(tx, ownerId, partner);
    return tx.transaction.create({
      data: { ...data, bucketId: bucket.id, counterpartyId: counterparty?.id ?? null, counterpartyName: counterparty?.name ?? null, source: "MANUAL" },
      select: { id: true },
    });
  });
}

export async function updateOwnedTransaction(ownerId: string, id: string, form: FormData) {
  const { data, partner } = readTransaction(form);
  const transaction = await ownedManualTransaction(ownerId, id);
  return withBalanceRecalculation(transaction.bucketId, async (tx) => {
    const counterparty = await resolveCounterparty(tx, ownerId, partner);
    // A free-text name from before the partner picker stays until a partner is chosen.
    const counterpartyName = counterparty?.name ?? (transaction.counterpartyId ? null : transaction.counterpartyName);
    return tx.transaction.update({
      where: { id: transaction.id },
      data: { ...data, counterpartyId: counterparty?.id ?? null, counterpartyName },
      select: { id: true },
    });
  });
}

export async function deleteOwnedTransaction(ownerId: string, id: string) {
  const transaction = await ownedManualTransaction(ownerId, id);
  return withBalanceRecalculation(transaction.bucketId, (tx) => tx.transaction.delete({ where: { id: transaction.id } }));
}

/**
 * Assigns the partner of any booking, imported ones included; a partner chosen
 * as new is created. Balance adjustments have no partner.
 */
export async function assignOwnedTransactionPartner(ownerId: string, id: string, input: unknown) {
  const choice = readPartnerChoice(input);
  if (choice === undefined) throw new TransactionError("Ungültiger Partner.");
  const transaction = await prisma.transaction.findFirst({ where: { id, bucket: { ownerId } }, select: { id: true, source: true } });
  if (!transaction) throw new TransactionError("Buchung nicht gefunden oder kein Zugriff.");
  if (transaction.source === "BALANCE_ADJUSTMENT") throw new TransactionError("Einem Saldoabgleich kann kein Partner zugeordnet werden.");
  return prisma.$transaction(async (tx) => {
    const [partnerId] = await resolvePartnerChoices(tx, ownerId, [choice]);
    if (choice && !partnerId) throw new TransactionError("Der Partner wurde nicht gefunden. Bitte wähle ihn erneut aus.");
    // A manual booking has no bank-side name: its partner name is the partner's.
    const name = transaction.source === "MANUAL" && partnerId
      ? (await tx.partner.findUnique({ where: { id: partnerId }, select: { name: true } }))?.name
      : undefined;
    return tx.transaction.update({ where: { id: transaction.id }, data: { counterpartyId: partnerId, ...(name ? { counterpartyName: name } : {}) }, select: { id: true } });
  });
}
