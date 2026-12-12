"use server";

import { revalidatePath } from "next/cache";
import { requireSession } from "@/lib/session";
import type { ActionResult } from "@/lib/action-result";
import { BalanceError, createOwnedCheckpoint, deleteOwnedCheckpoint, updateOwnedCheckpoint } from "@/lib/balance-service";
import { MergeError, mergeOwnedTransactions } from "@/lib/transaction-merge";
import { TransactionError, assignOwnedTransactionPartner, createOwnedTransaction, deleteOwnedTransaction, updateOwnedTransaction } from "@/lib/transaction-service";

async function mutate(work: (ownerId: string) => Promise<unknown>, failure: string): Promise<ActionResult> {
  const { user } = await requireSession();
  try {
    await work(user.id);
  } catch (error) {
    if (error instanceof BalanceError || error instanceof TransactionError || error instanceof MergeError) return { error: error.message };
    console.error(error);
    return { error: failure };
  }
  revalidatePath("/transactions", "layout");
  return { success: true };
}

const CHECKPOINT_FAILURE = "Der Saldo konnte nicht gespeichert werden. Bitte versuche es erneut.";
const TRANSACTION_FAILURE = "Die Buchung konnte nicht gespeichert werden. Bitte versuche es erneut.";

export async function createCheckpoint(form: FormData): Promise<ActionResult> {
  return mutate((ownerId) => createOwnedCheckpoint(ownerId, form), CHECKPOINT_FAILURE);
}

export async function updateCheckpoint(id: string, form: FormData): Promise<ActionResult> {
  if (typeof id !== "string" || !id) return { error: "Ungültiger Saldo." };
  return mutate((ownerId) => updateOwnedCheckpoint(ownerId, id, form), CHECKPOINT_FAILURE);
}

export async function deleteCheckpoint(id: string): Promise<ActionResult> {
  if (typeof id !== "string" || !id) return { error: "Ungültiger Saldo." };
  return mutate((ownerId) => deleteOwnedCheckpoint(ownerId, id), CHECKPOINT_FAILURE);
}

// Saving a manual booking may create the partner chosen in it.
export async function createTransaction(form: FormData): Promise<ActionResult> {
  const result = await mutate((ownerId) => createOwnedTransaction(ownerId, form), TRANSACTION_FAILURE);
  if (result.success) revalidatePath("/partners", "layout");
  return result;
}

export async function updateTransaction(id: string, form: FormData): Promise<ActionResult> {
  if (typeof id !== "string" || !id) return { error: "Ungültige Buchung." };
  const result = await mutate((ownerId) => updateOwnedTransaction(ownerId, id, form), TRANSACTION_FAILURE);
  if (result.success) revalidatePath("/partners", "layout");
  return result;
}

export async function deleteTransaction(id: string): Promise<ActionResult> {
  if (typeof id !== "string" || !id) return { error: "Ungültige Buchung." };
  return mutate((ownerId) => deleteOwnedTransaction(ownerId, id), "Die Buchung konnte nicht gelöscht werden. Bitte versuche es erneut.");
}

export async function assignTransactionPartner(id: string, partner: unknown): Promise<ActionResult> {
  if (typeof id !== "string" || !id) return { error: "Ungültige Buchung." };
  const result = await mutate((ownerId) => assignOwnedTransactionPartner(ownerId, id, partner), "Der Partner konnte nicht zugeordnet werden. Bitte versuche es erneut.");
  if (result.success) revalidatePath("/partners", "layout");
  return result;
}

/** Abgleich: merges a manual booking with an imported one; keepJournal ("manual" | "bank") when both have one. */
export async function mergeTransactions(id: string, otherId: string, keepJournal?: unknown): Promise<ActionResult> {
  if (typeof id !== "string" || !id || typeof otherId !== "string" || !otherId) return { error: "Ungültige Buchung." };
  const result = await mutate((ownerId) => mergeOwnedTransactions(ownerId, id, otherId, keepJournal), "Die Buchungen konnten nicht zusammengeführt werden. Bitte versuche es erneut.");
  if (result.success) {
    revalidatePath("/journal", "layout");
    revalidatePath("/imports", "layout");
  }
  return result;
}
