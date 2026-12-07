"use server";

import { revalidatePath } from "next/cache";
import { requireSession } from "@/lib/session";
import type { ActionResult } from "@/lib/action-result";
import { ImportError, createOwnedImport, deleteOwnedImport, executeOwnedImport } from "@/lib/transaction-import-service";

type IdResult = { id: string; error?: never } | { id?: never; error: string };

function failure(error: unknown, fallback: string) {
  if (error instanceof ImportError) return { error: error.message };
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

export async function runImport(id: string, mapping: unknown): Promise<ActionResult> {
  const { user } = await requireSession();
  if (typeof id !== "string" || !id) return { error: "Ungültiger Import." };
  try {
    await executeOwnedImport(user.id, id, mapping);
  } catch (error) {
    return failure(error, "Der Import ist fehlgeschlagen. Es wurden keine Buchungen gespeichert.");
  }
  revalidatePath("/imports");
  revalidatePath(`/imports/${id}`);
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
  return { success: true };
}
