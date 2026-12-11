import type { Metadata } from "next";
import Link from "next/link";
import { notFound } from "next/navigation";
import { requireSession } from "@/lib/session";
import { prisma } from "@/lib/prisma";
import { loadProjectSettlement } from "@/lib/project-settlement";
import { bookingAccountTypeLabels } from "@/lib/booking-account-types";
import { loadProjectRegistrations } from "@/lib/project-registration";
import { Registrations } from "./registrations";

export async function generateMetadata({ params }: PageProps<"/projects/[id]">): Promise<Metadata> {
  const { user } = await requireSession();
  const { id } = await params;
  const project = await prisma.project.findFirst({ where: { id, ownerId: user.id }, select: { name: true } });
  return { title: `${project ? `Auswertung ${project.name}` : "Auswertung"} | My Finances` };
}

const money = new Intl.NumberFormat("de-DE", { style: "currency", currency: "EUR" });
const day = new Intl.DateTimeFormat("de-DE", { dateStyle: "medium", timeZone: "UTC" });
const formatDay = (iso: string) => day.format(new Date(iso + "T00:00:00Z"));
const amount = (cents: number) => <span className={cents < 0 ? "text-red-700" : ""}>{money.format(cents / 100)}</span>;
const cell = (cents: number | undefined) => (cents ? amount(cents) : <span className="text-slate-300">–</span>);

/** "Anna schuldet dir 12,00 €" from the owner's point of view; positive: the partner owes. */
function balanceText(name: string, cents: number) {
  if (cents === 0) return "quitt";
  return cents > 0 ? `${name} schuldet dir ${money.format(cents / 100)}` : `du schuldest ${name} ${money.format(-cents / 100)}`;
}

/**
 * Auswertung of a project before its Abrechnung: receivables, prepayments and
 * liabilities per partner within the project, and the Abrechnungsbuchungssatz
 * that nets them to one receivable or liability per partner.
 */
export default async function ProjectSettlementPage({ params }: PageProps<"/projects/[id]">) {
  const { user } = await requireSession();
  const { id } = await params;
  const [data, registrations, partnerOptions] = await Promise.all([
    loadProjectSettlement(user.id, id),
    loadProjectRegistrations(user.id, id),
    prisma.partner.findMany({ where: { ownerId: user.id }, orderBy: { name: "asc" }, select: { id: true, name: true, type: true } }),
  ]);
  if (!data) notFound();
  const { project, columns, partners, unassigned } = data;
  const open = partners.filter((partner) => partner.settlementLines > 0);
  const skipped = partners.filter((partner) => partner.skipped);
  const totals = Object.fromEntries(columns.map((column) => [column.id,
    partners.reduce((sum, partner) => sum + (partner.cells[column.id] ?? 0), 0) + (unassigned?.cells[column.id] ?? 0)]));
  const period = project.startDate || project.endDate
    ? `${project.startDate ? formatDay(project.startDate) : "…"} – ${project.endDate ? formatDay(project.endDate) : "offen"}`
    : null;
  const year = new Date().getUTCFullYear();
  const reportQuery = new URLSearchParams({ from: project.startDate ?? `${year}-01-01`, to: project.endDate ?? `${year}-12-31`, project: project.id }).toString();

  return (
    <main className="flex-1 bg-slate-50 px-6 py-10 text-slate-900">
      <div className="mx-auto max-w-6xl">
        <Link href="/projects" className="text-sm text-emerald-700 hover:underline">← Projekte</Link>
        <div className="mt-3 flex flex-wrap items-end justify-between gap-4">
          <div className="mr-auto">
            <p className="text-sm text-slate-500">
              Auswertung · Projekt Nr. {project.number}{period && <> · {period}</>}{project.status === "CLOSED" && <> · abgeschlossen</>}
            </p>
            <h1 className="mt-1 text-3xl font-semibold">{project.label}</h1>
            {project.description && <p className="mt-2 max-w-3xl text-slate-600">{project.description}</p>}
          </div>
          <div className="flex gap-x-4 text-sm">
            <Link href={`/income-statement?${reportQuery}`} className="text-emerald-700 hover:underline">Erfolgsrechnung</Link>
            <Link href={`/balance-sheet?${reportQuery}`} className="text-emerald-700 hover:underline">Vermögen</Link>
          </div>
        </div>

        <dl className="mt-6 grid gap-4 sm:grid-cols-3">
          {[["Erträge", data.income], ["Aufwendungen", data.expenses], ["Ergebnis", data.income - data.expenses]].map(([label, cents]) => (
            <div key={label} className="rounded-xl border border-slate-200 bg-white p-4 shadow-sm">
              <dt className="text-sm text-slate-500">{label}</dt>
              <dd className="mt-1 text-xl font-semibold tabular-nums">{amount(cents as number)}</dd>
            </div>
          ))}
        </dl>

        <Registrations projectId={project.id} registrations={registrations.rows} partners={partnerOptions} suggestedDeposit={registrations.suggestedDeposit} />

        <section className="mt-6 rounded-xl border border-slate-200 bg-white shadow-sm" aria-labelledby="settlement-heading">
          <div className="flex flex-wrap items-start justify-between gap-4 px-5 pt-5">
            <div className="max-w-3xl">
              <h2 id="settlement-heading" className="text-lg font-semibold">Offene Posten je Partner</h2>
              <p className="mt-1 text-sm text-slate-600">
                Forderungen, Anzahlungen und Verbindlichkeiten mit Projektzuordnung{project.hasChildren ? " (inklusive Unterprojekte)" : ""}.
                Der Abrechnungsbuchungssatz stellt je Partner alle Konten auf 0 und bucht den Saldo auf genau eine Forderung oder Verbindlichkeit.
              </p>
            </div>
            {open.length > 0
              ? <Link href={`/journal/new?settle=${project.id}`} className="rounded-lg bg-emerald-700 px-4 py-2.5 text-sm font-semibold text-white hover:bg-emerald-800">
                Abrechnungsbuchungssatz erstellen
              </Link>
              : <span className="rounded-lg border border-slate-200 px-4 py-2.5 text-sm text-slate-500">Nichts zu verrechnen</span>}
          </div>
          {open.length > 0 && <p className="px-5 pt-2 text-sm text-slate-600">
            Wird vorbereitet für {open.map((partner) => partner.name).join(", ")}. Du prüfst den Buchungssatz, bevor er gebucht wird.
          </p>}
          {skipped.length > 0 && <p role="status" className="px-5 pt-2 text-sm text-amber-700">
            Für {skipped.map((partner) => partner.name).join(", ")} fehlt ein bebuchbares Forderungs- bzw. Verbindlichkeitskonto; sie werden nicht verrechnet.
          </p>}

          {partners.length === 0 && !unassigned
            ? <p role="status" className="m-5 rounded-xl border border-dashed border-slate-300 p-10 text-center text-sm text-slate-600">
              In diesem Projekt gibt es keine Forderungen, Anzahlungen oder Verbindlichkeiten gegenüber Partnern.
            </p>
            : <div className="mt-4 overflow-x-auto">
              <table className="w-full min-w-[760px] text-sm tabular-nums">
                <thead className="bg-slate-50 text-left text-xs text-slate-500">
                  <tr>
                    <th scope="col" className="px-4 py-2 font-medium">Partner</th>
                    {columns.map((column) => <th key={column.id} scope="col" className="px-4 py-2 text-right font-medium">
                      {column.name}<span className="block font-normal text-slate-400">{bookingAccountTypeLabels[column.type]}</span>
                    </th>)}
                    <th scope="col" className="px-4 py-2 text-right font-medium">Saldo im Projekt</th>
                    <th scope="col" className="px-4 py-2 text-right font-medium" title="Über alle Buchungen mit dem Partner, auch Zahlungen ohne Projekt">Gesamt</th>
                  </tr>
                </thead>
                <tbody>
                  {partners.map((partner) => <tr key={partner.id} className="border-t border-slate-100 align-top">
                    <th scope="row" className="px-4 py-2 text-left font-normal">
                      <Link href={`/partners/${partner.id}?project=${project.id}`} className="font-medium hover:text-emerald-700 hover:underline">{partner.name}</Link>
                      <span className="block text-xs text-slate-500">
                        {partner.settlementLines > 0 ? "wird verrechnet" : partner.net === 0 ? "quitt" : partner.skipped ? "nicht verrechenbar" : "abgerechnet"}
                      </span>
                    </th>
                    {columns.map((column) => <td key={column.id} className="px-4 py-2 text-right">{cell(partner.cells[column.id])}</td>)}
                    <td className="px-4 py-2 text-right font-semibold" title={balanceText(partner.name, partner.net)}>{amount(partner.net)}</td>
                    <td className="px-4 py-2 text-right text-slate-600" title={balanceText(partner.name, partner.overall)}>{amount(partner.overall)}</td>
                  </tr>)}
                  {unassigned && <tr className="border-t border-slate-100 align-top">
                    <th scope="row" className="px-4 py-2 text-left font-normal italic text-slate-600">
                      Ohne Partner<span className="block text-xs not-italic text-slate-500">wird nicht verrechnet</span>
                    </th>
                    {columns.map((column) => <td key={column.id} className="px-4 py-2 text-right">{cell(unassigned.cells[column.id])}</td>)}
                    <td className="px-4 py-2 text-right font-semibold">{amount(unassigned.net)}</td>
                    <td className="px-4 py-2" />
                  </tr>}
                </tbody>
                <tfoot>
                  <tr className="border-t-2 border-slate-300 font-semibold">
                    <th scope="row" className="px-4 py-2 text-left">Summe</th>
                    {columns.map((column) => <td key={column.id} className="px-4 py-2 text-right">{amount(totals[column.id])}</td>)}
                    <td className="px-4 py-2 text-right">{amount(Object.values(totals).reduce((sum, cents) => sum + cents, 0))}</td>
                    <td className="px-4 py-2" />
                  </tr>
                </tfoot>
              </table>
            </div>}
          <p className="px-5 py-4 text-xs text-slate-500">
            Positive Beträge: der Partner schuldet dir (Forderung, geleistete Anzahlung). Negative: du schuldest ihm (Verbindlichkeit, erhaltene Anzahlung).
            „Gesamt“ umfasst alle Buchungen mit dem Partner, auch Zahlungen ohne Projekt.
          </p>
        </section>
      </div>
    </main>
  );
}
