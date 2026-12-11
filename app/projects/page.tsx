import type { Metadata } from "next";
import { requireSession } from "@/lib/session";
import { prisma } from "@/lib/prisma";
import { toCents } from "@/lib/journal";
import { projectTree, projectWithDescendants } from "@/lib/project";
import { ProjectManager, type ProjectRow } from "./project-manager";

export const metadata: Metadata = { title: "Projekte | My Finances" };

const isoDay = (date: Date) => date.toISOString().slice(0, 10);

export default async function ProjectsPage() {
  const { user } = await requireSession();
  const [projects, sums, partners] = await Promise.all([
    prisma.project.findMany({
      where: { ownerId: user.id },
      select: {
        id: true, number: true, name: true, description: true, parentId: true, position: true, status: true, startDate: true, endDate: true,
        participants: { orderBy: [{ position: "asc" }, { number: "asc" }], select: { partner: { select: { id: true, name: true } } } },
      },
    }),
    // Lifetime totals per project and account type, with the first and last booking day.
    prisma.$queryRaw<{ projectId: string; type: string; amount: string; first: Date; last: Date }[]>`
      SELECT l."projectId", a."type"::text AS "type", sum(l."amount")::text AS "amount", min(j."date") AS "first", max(j."date") AS "last"
      FROM "JournalLine" AS l
      JOIN "Journal" AS j ON j."id" = l."journalId"
      JOIN "BookingAccount" AS a ON a."id" = l."bookingAccountId"
      WHERE j."ownerId" = ${user.id} AND l."projectId" IS NOT NULL
      GROUP BY 1, 2`,
    prisma.partner.findMany({ where: { ownerId: user.id }, orderBy: { name: "asc" }, select: { id: true, name: true, type: true } }),
  ]);

  type Totals = { income: number; expenses: number; capital: number; first: string | null; last: string | null };
  const direct = new Map<string, Totals>();
  for (const sum of sums) {
    const totals = direct.get(sum.projectId) ?? { income: 0, expenses: 0, capital: 0, first: null, last: null };
    const cents = toCents(sum.amount);
    if (sum.type === "INCOME") totals.income -= cents;
    if (sum.type === "EXPENSES") totals.expenses += cents;
    totals.capital += cents;
    const first = isoDay(sum.first);
    const last = isoDay(sum.last);
    if (!totals.first || first < totals.first) totals.first = first;
    if (!totals.last || last > totals.last) totals.last = last;
    direct.set(sum.projectId, totals);
  }

  const rows: ProjectRow[] = projectTree(projects).map(({ project, depth, path }) => {
    const totals: Totals = { income: 0, expenses: 0, capital: 0, first: null, last: null };
    for (const id of projectWithDescendants(project.id, projects)) {
      const own = direct.get(id);
      if (!own) continue;
      totals.income += own.income;
      totals.expenses += own.expenses;
      totals.capital += own.capital;
      if (own.first && (!totals.first || own.first < totals.first)) totals.first = own.first;
      if (own.last && (!totals.last || own.last > totals.last)) totals.last = own.last;
    }
    return {
      id: project.id, number: project.number, name: project.name, description: project.description, parentId: project.parentId, status: project.status,
      startDate: project.startDate ? isoDay(project.startDate) : null, endDate: project.endDate ? isoDay(project.endDate) : null,
      participants: project.participants.map((item) => item.partner),
      depth, path: path.map((item) => item.name).join(" › "), hasChildren: projects.some((other) => other.parentId === project.id), hasBookings: direct.has(project.id),
      ...totals,
    };
  });

  return (
    <main className="flex-1 bg-slate-50 px-6 py-10 text-slate-900">
      <div className="mx-auto max-w-6xl">
        <ProjectManager projects={rows} partners={partners} />
      </div>
    </main>
  );
}
