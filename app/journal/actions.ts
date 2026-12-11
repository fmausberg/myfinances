"use server";

import { revalidatePath } from "next/cache";
import { requireSession } from "@/lib/session";
import type { ActionResult } from "@/lib/action-result";
import { JournalError, createOwnedJournal, deleteOwnedJournal, openTransactionJournal, saveOwnedJournal } from "@/lib/journal-service";

function failure(error: unknown, message: string) {
  if (error instanceof JournalError) return { error: error.message };
  console.error(error);
  return { error: message };
}

/** Opens (and on first use creates) the journal of a transaction. */
export async function bookTransaction(transactionId: string): Promise<{ id: string; error?: never } | { id?: never; error: string }> {
  const { user } = await requireSession();
  if (typeof transactionId !== "string" || !transactionId) return { error: "Ungültige Transaktion." };
  try {
    const journal = await openTransactionJournal(user.id, transactionId);
    revalidatePath("/transactions", "layout");
    return { id: journal.id };
  } catch (error) {
    return failure(error, "Der Buchungssatz konnte nicht angelegt werden. Bitte versuche es erneut.");
  }
}

/** Creates a journal without a transaction, e.g. a receivable on the day it arises. */
export async function createJournal(input: unknown): Promise<{ id: string; error?: never } | { id?: never; error: string }> {
  const { user } = await requireSession();
  try {
    const journal = await createOwnedJournal(user.id, input);
    revalidatePath("/journal", "layout");
    revalidatePath("/partners", "layout");
    revalidatePath("/projects", "layout");
    return { id: journal.id };
  } catch (error) {
    return failure(error, "Der Buchungssatz konnte nicht angelegt werden. Bitte versuche es erneut.");
  }
}

export async function saveJournal(id: string, input: unknown): Promise<ActionResult> {
  const { user } = await requireSession();
  if (typeof id !== "string" || !id) return { error: "Ungültiger Buchungssatz." };
  try {
    await saveOwnedJournal(user.id, id, input);
  } catch (error) {
    return failure(error, "Der Buchungssatz konnte nicht gespeichert werden. Bitte versuche es erneut.");
  }
  revalidatePath("/journal", "layout");
  revalidatePath("/transactions", "layout");
  revalidatePath("/partners", "layout");
  revalidatePath("/projects", "layout");
  return { success: true };
}

export async function deleteJournal(id: string): Promise<ActionResult> {
  const { user } = await requireSession();
  if (typeof id !== "string" || !id) return { error: "Ungültiger Buchungssatz." };
  try {
    await deleteOwnedJournal(user.id, id);
  } catch (error) {
    return failure(error, "Der Buchungssatz konnte nicht verworfen werden. Bitte versuche es erneut.");
  }
  revalidatePath("/journal", "layout");
  revalidatePath("/transactions", "layout");
  revalidatePath("/partners", "layout");
  revalidatePath("/projects", "layout");
  return { success: true };
}
