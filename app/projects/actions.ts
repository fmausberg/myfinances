"use server";

import { revalidatePath } from "next/cache";
import { Prisma } from "@/generated/prisma/client";
import { prisma } from "@/lib/prisma";
import { requireSession } from "@/lib/session";
import type { ActionResult } from "@/lib/action-result";
import { parseDate } from "@/lib/csv-import";
import { nextPosition } from "@/lib/list-position";
import { isProjectDescendant } from "@/lib/project";
import { readPartnerChoice, type PartnerChoice } from "@/lib/partner-choice";
import { resolvePartnerChoices } from "@/lib/partner-service";
import { MAX_SPLIT_PARTICIPANTS } from "@/lib/split";
import { RegistrationError, deleteProjectRegistration, saveProjectRegistration } from "@/lib/project-registration";

const transactionOptions = { isolationLevel: Prisma.TransactionIsolationLevel.Serializable, timeout: 30000 } as const;

function revalidate() {
  revalidatePath("/projects", "layout");
  revalidatePath("/partners", "layout");
  revalidatePath("/journal", "layout");
  revalidatePath("/income-statement");
  revalidatePath("/balance-sheet");
}

class ParticipantError extends Error {}

function failure(error: unknown, message: string): ActionResult {
  if (error instanceof ParticipantError) return { error: "Ein Teilnehmer wurde nicht gefunden. Bitte wähle ihn erneut aus." };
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
  // Teilnehmer: existing partners or new ones to create, as JSON; missing for forms without the field.
  let participants: PartnerChoice[] | null = null;
  if (formData.has("participants")) {
    let raw: unknown;
    try {
      raw = JSON.parse(read("participants"));
    } catch {
      raw = null;
    }
    if (!Array.isArray(raw) || raw.length > MAX_SPLIT_PARTICIPANTS) return { error: "Ungültige Teilnehmer." };
    participants = raw.map(readPartnerChoice).filter((choice): choice is NonNullable<PartnerChoice> => Boolean(choice));
  }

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
      const projectId = current
        ? (await tx.project.update({ where: { id: current.id, ownerId: user.id }, data: { ...data, position }, select: { id: true } })).id
        : (await tx.project.create({ data: { ...data, position, ownerId: user.id }, select: { id: true } })).id;
      if (participants) {
        const partnerIds = await resolvePartnerChoices(tx, user.id, participants);
        // Thrown, not returned, so the project changes above are rolled back as well.
        if (partnerIds.some((partnerId) => !partnerId)) throw new ParticipantError();
        const unique = [...new Set(partnerIds as string[])];
        // Kept Teilnehmer keep their Anmeldung; removed ones lose it together with its Anzahlung journal.
        const existing = await tx.projectParticipant.findMany({ where: { projectId }, select: { id: true, partnerId: true, journalId: true } });
        const removed = existing.filter((item) => !unique.includes(item.partnerId));
        await tx.projectParticipant.deleteMany({ where: { id: { in: removed.map((item) => item.id) } } });
        const journalIds = removed.flatMap((item) => (item.journalId ? [item.journalId] : []));
        if (journalIds.length) await tx.journal.deleteMany({ where: { id: { in: journalIds }, ownerId: user.id } });
        for (const [position, partnerId] of unique.entries()) {
          const kept = existing.find((item) => item.partnerId === partnerId);
          if (kept) await tx.projectParticipant.update({ where: { id: kept.id }, data: { position } });
          else await tx.projectParticipant.create({ data: { projectId, partnerId, position } });
        }
      }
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

function registrationFailure(error: unknown, message: string): ActionResult {
  if (error instanceof RegistrationError) return { error: error.message };
  return failure(error, message);
}

/** Creates (registrationId null) or changes an Anmeldung with its Anzahlung journal. */
export async function saveRegistration(projectId: string, registrationId: string | null, input: unknown): Promise<ActionResult> {
  const { user } = await requireSession();
  if (typeof projectId !== "string" || !projectId || (registrationId !== null && (typeof registrationId !== "string" || !registrationId))) {
    return { error: "Ungültige Anmeldung." };
  }
  try {
    await saveProjectRegistration(user.id, projectId, registrationId, input);
  } catch (error) {
    return registrationFailure(error, "Die Anmeldung konnte nicht gespeichert werden. Bitte versuche es erneut.");
  }
  revalidate();
  return { success: true };
}

export async function deleteRegistration(registrationId: string): Promise<ActionResult> {
  const { user } = await requireSession();
  if (typeof registrationId !== "string" || !registrationId) return { error: "Ungültige Anmeldung." };
  try {
    await deleteProjectRegistration(user.id, registrationId);
  } catch (error) {
    return registrationFailure(error, "Die Anmeldung konnte nicht gelöscht werden. Bitte versuche es erneut.");
  }
  revalidate();
  return { success: true };
}
