"use server";

import { revalidatePath } from "next/cache";
import { requireSession } from "@/lib/session";
import type { ActionResult } from "@/lib/action-result";
import { ImportError, createOwnedImport, deleteOwnedImport, executeOwnedImport, previewOwnedImportMatches, type ImportMatch } from "@/lib/transaction-import-service";
import { MergeError } from "@/lib/transaction-merge";

type IdResult = { id: string; error?: never } | { id?: never; error: string };

function failure(error: unknown, fallback: string) {
  if (error instanceof ImportError || error instanceof MergeError) return { error: error.message };
  console.error(error);
  return { error: fallback };
}

export async function uploadImport(form: FormData): Promise<IdResult> {
  const { user } = await requireSession();
  try {
    const { id } = await createOwnedImport(user.id, form);
    revalidatePath("/imports");
    return { id };
  } catch (error) {
    return failure(error, "Die Datei konnte nicht hochgeladen werden. Bitte versuche es erneut.");
  }
}

/** Abgleich-Vorschläge: new rows of the file that fit manual bookings of the bucket. */
export async function previewImportMatches(id: string, mapping: unknown): Promise<{ matches: ImportMatch[]; error?: never } | { matches?: never; error: string }> {
  const { user } = await requireSession();
  if (typeof id !== "string" || !id) return { error: "Ungültiger Import." };
  try {
    return { matches: await previewOwnedImportMatches(user.id, id, mapping) };
  } catch (error) {
    return failure(error, "Der Abgleich mit manuellen Buchungen ist fehlgeschlagen. Bitte versuche es erneut.");
  }
}

/** merges: [{ line, transactionId }], rows merged into manual bookings instead of being created. */
export async function runImport(id: string, mapping: unknown, merges?: unknown): Promise<ActionResult> {
  const { user } = await requireSession();
  if (typeof id !== "string" || !id) return { error: "Ungültiger Import." };
  try {
    await executeOwnedImport(user.id, id, mapping, merges);
  } catch (error) {
    return failure(error, "Der Import ist fehlgeschlagen. Es wurden keine Buchungen gespeichert.");
  }
  revalidatePath("/imports");
  revalidatePath(`/imports/${id}`);
  revalidatePath("/transactions", "layout");
  return { success: true };
}

export async function deleteImport(id: string): Promise<ActionResult> {
  const { user } = await requireSession();
  if (typeof id !== "string" || !id) return { error: "Ungültiger Import." };
  try {
    await deleteOwnedImport(user.id, id);
  } catch (error) {
    return failure(error, "Der Import konnte nicht gelöscht werden.");
  }
  revalidatePath("/imports");
  revalidatePath("/transactions", "layout");
  return { success: true };
}
