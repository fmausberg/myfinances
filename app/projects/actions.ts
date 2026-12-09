"use server";

import { revalidatePath } from "next/cache";
import { Prisma } from "@/generated/prisma/client";
import { prisma } from "@/lib/prisma";
import { requireSession } from "@/lib/session";
import type { ActionResult } from "@/lib/action-result";
import { parseDate } from "@/lib/csv-import";
import { nextPosition } from "@/lib/list-position";
import { isProjectDescendant } from "@/lib/project";

const transactionOptions = { isolationLevel: Prisma.TransactionIsolationLevel.Serializable, timeout: 30000 } as const;

function revalidate() {
  revalidatePath("/projects");
  revalidatePath("/journal", "layout");
  revalidatePath("/income-statement");
  revalidatePath("/balance-sheet");
}

function failure(error: unknown, message: string): ActionResult {
  if (error instanceof Prisma.PrismaClientKnownRequestError) {
    if (error.code === "P2034") return { error: "Die Daten wurden gleichzeitig geändert. Bitte lade die Seite neu und versuche es erneut." };
    if (error.code === "P2003") return { error: "Das Projekt wird noch verwendet und kann nicht gelöscht werden." };
  }
  console.error(error);
  return { error: message };
}

export async function saveProject(id: string | null, formData: FormData): Promise<ActionResult> {
  const { user } = await requireSession();
  if (id !== null && (typeof id !== "string" || !id)) return { error: "Ungültiges Projekt." };
  const read = (key: string) => {
    const value = formData.get(key);
    return typeof value === "string" ? value.trim() : "";
  };
  const name = read("name");
  const status = read("status") || "ACTIVE";
  const parentId = read("parentId") || null;
  const rawStart = read("startDate");
  const rawEnd = read("endDate");
  if (!name) return { error: "Bitte gib einen Namen ein." };
  if (name.length > 200) return { error: "Der Name darf höchstens 200 Zeichen lang sein." };
  if (status !== "ACTIVE" && status !== "CLOSED") return { error: "Bitte wähle einen gültigen Status." };
  const startDate = rawStart ? parseDate(rawStart, "YYYY-MM-DD") : null;
  const endDate = rawEnd ? parseDate(rawEnd, "YYYY-MM-DD") : null;
  if (rawStart && !startDate) return { error: "Bitte gib ein gültiges Startdatum an." };
  if (rawEnd && !endDate) return { error: "Bitte gib ein gültiges Enddatum an." };
  if (startDate && endDate && startDate > endDate) return { error: "Das Enddatum liegt vor dem Startdatum." };
  const data = { name, description: read("description").slice(0, 2000) || null, status, startDate, endDate, parentId } as const;

  try {
    const result = await prisma.$transaction(async (tx): Promise<ActionResult> => {
      const projects = await tx.project.findMany({ where: { ownerId: user.id }, select: { id: true, parentId: true, position: true } });
      const current = id ? projects.find((project) => project.id === id) : null;
      if (id && !current) return { error: "Projekt nicht gefunden oder kein Zugriff." };
      if (parentId) {
        if (!projects.some((project) => project.id === parentId)) return { error: "Das übergeordnete Projekt wurde nicht gefunden." };
        if (id && isProjectDescendant(parentId, id, projects)) return { error: "Ein Projekt darf nicht unter sich selbst oder eines seiner Unterprojekte verschoben werden." };
      }
      const position = !current || current.parentId !== parentId
        ? nextPosition(projects.filter((project) => project.parentId === parentId))
        : current.position;
      if (current) await tx.project.update({ where: { id: current.id, ownerId: user.id }, data: { ...data, position } });
      else await tx.project.create({ data: { ...data, position, ownerId: user.id } });
      return { success: true };
    }, transactionOptions);
    if (result.error) return result;
  } catch (error) {
    return failure(error, "Das Projekt konnte nicht gespeichert werden. Bitte versuche es erneut.");
  }
  revalidate();
  return { success: true };
}

/** Deletes an unused project. Projects with bookings or sub-projects are closed instead. */
export async function deleteProject(id: string): Promise<ActionResult> {
  const { user } = await requireSession();
  if (typeof id !== "string" || !id) return { error: "Ungültiges Projekt." };
  try {
    const project = await prisma.project.findFirst({
      where: { id, ownerId: user.id },
      select: { _count: { select: { children: true, journalLines: true } } },
    });
    if (!project) return { error: "Projekt nicht gefunden oder kein Zugriff." };
    if (project._count.children) return { error: "Das Projekt hat Unterprojekte. Verschiebe oder lösche sie zuerst." };
    if (project._count.journalLines) return { error: "Auf das Projekt wurde bereits gebucht. Schließe es stattdessen ab." };
    await prisma.project.delete({ where: { id, ownerId: user.id } });
  } catch (error) {
    return failure(error, "Das Projekt konnte nicht gelöscht werden. Bitte versuche es erneut.");
  }
  revalidate();
  return { success: true };
}
