"use server";

import { revalidatePath } from "next/cache";
import { requireSession } from "@/lib/session";
import type { ActionResult } from "@/lib/action-result";
import { BalanceError, createOwnedCheckpoint, deleteOwnedCheckpoint, updateOwnedCheckpoint } from "@/lib/balance-service";

async function mutate(work: (ownerId: string) => Promise<unknown>): Promise<ActionResult> {
  const { user } = await requireSession();
  try {
    await work(user.id);
  } catch (error) {
    if (error instanceof BalanceError) return { error: error.message };
    console.error(error);
    return { error: "Der Saldo konnte nicht gespeichert werden. Bitte versuche es erneut." };
  }
  revalidatePath("/transactions", "layout");
  return { success: true };
}

export async function createCheckpoint(form: FormData): Promise<ActionResult> {
  return mutate((ownerId) => createOwnedCheckpoint(ownerId, form));
}

export async function updateCheckpoint(id: string, form: FormData): Promise<ActionResult> {
  if (typeof id !== "string" || !id) return { error: "Ungültiger Saldo." };
  return mutate((ownerId) => updateOwnedCheckpoint(ownerId, id, form));
}

export async function deleteCheckpoint(id: string): Promise<ActionResult> {
  if (typeof id !== "string" || !id) return { error: "Ungültiger Saldo." };
  return mutate((ownerId) => deleteOwnedCheckpoint(ownerId, id));
}
