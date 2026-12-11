import "server-only";
import { cache } from "react";
import { prisma } from "@/lib/prisma";
import { projectOptions, projectSelect, projectWithDescendants } from "@/lib/project";

const loadProjects = cache((ownerId: string) => prisma.project.findMany({ where: { ownerId }, select: projectSelect }));

/**
 * Reads ?project= for the report pages. ids holds the chosen project with all its
 * sub-projects, or null for all bookings (also for an unknown or foreign id).
 */
export async function loadProjectFilter(ownerId: string, raw: unknown) {
  const projects = await loadProjects(ownerId);
  const options = projectOptions(projects);
  const selected = typeof raw === "string" ? options.find((option) => option.id === raw) ?? null : null;
  return { options, selected, ids: selected ? projectWithDescendants(selected.id, projects) : null };
}

/** Teilnehmer per project id, in their order; preselected when a line of the project is split. */
export async function loadProjectParticipants(ownerId: string): Promise<Record<string, string[]>> {
  const rows = await prisma.projectParticipant.findMany({
    where: { project: { ownerId }, partner: { ownerId } },
    orderBy: [{ position: "asc" }, { number: "asc" }],
    select: { projectId: true, partnerId: true },
  });
  const result: Record<string, string[]> = {};
  for (const row of rows) (result[row.projectId] ??= []).push(row.partnerId);
  return result;
}
