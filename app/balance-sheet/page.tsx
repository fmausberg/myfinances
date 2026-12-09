import type { Metadata } from "next";
import Link from "next/link";
import { requireSession } from "@/lib/session";
import { MAX_YEARS, readRange } from "@/lib/income-statement";
import { loadBalanceSheet } from "@/lib/balance-sheet";
import { periodLabel, rangePresets } from "@/lib/report-periods";
import { loadProjectFilter } from "@/lib/project-service";
import { BalanceSheetTable } from "./balance-sheet-table";

export async function generateMetadata({ searchParams }: PageProps<"/balance-sheet">): Promise<Metadata> {
  const { user } = await requireSession();
  const { from, to, project: rawProject } = await searchParams;
  const range = readRange(from, to);
  const project = await loadProjectFilter(user.id, rawProject);
  return { title: ["Vermögensaufstellung", periodLabel(range.from, range.to), project.selected?.label].filter(Boolean).join(" · ") + " | My Finances" };
}

const inputClass = "mt-1 rounded-lg border border-slate-300 bg-white px-3 py-2 text-sm outline-none focus:border-emerald-600 focus:ring-2 focus:ring-emerald-100";
const day = new Intl.DateTimeFormat("de-DE", { dateStyle: "medium", timeZone: "UTC" });

export default async function BalanceSheetPage({ searchParams }: PageProps<"/balance-sheet">) {
  const { user } = await requireSession();
  const { from: rawFrom, to: rawTo, project: rawProject } = await searchParams;
  const range = readRange(rawFrom, rawTo);
  const project = await loadProjectFilter(user.id, rawProject);
  const data = await loadBalanceSheet(user.id, range.from, range.to, project.ids);
  const currency = data.currencies.length === 1 ? data.currencies[0] : "EUR";

  return (
    <main className="flex-1 bg-slate-50 px-6 py-10 text-slate-900">
      <div className="w-full">
        <div className="flex flex-wrap items-end justify-between gap-4">
          <div className="mr-auto">
            <h1 className="text-3xl font-semibold">Vermögensaufstellung{project.selected && <span className="text-slate-500"> · {project.selected.label}</span>}</h1>
            <p className="mt-2 text-slate-600">Vermögen, Verbindlichkeiten und Eigenkapital vom {day.format(new Date(range.from))} bis {day.format(new Date(range.to))}, jeweils zum Ende der Periode · Beträge in {currency}</p>
          </div>
          <form method="get" className="flex flex-wrap items-end gap-3">
            <div><label htmlFor="from" className="text-sm font-medium">Von</label><br />
              <input id="from" name="from" type="date" required defaultValue={range.from} className={inputClass} /></div>
            <div><label htmlFor="to" className="text-sm font-medium">Bis</label><br />
              <input id="to" name="to" type="date" required defaultValue={range.to} className={inputClass} /></div>
            {project.options.length > 0 && <div><label htmlFor="project" className="text-sm font-medium">Projekt</label><br />
              <select id="project" name="project" defaultValue={project.selected?.id ?? ""} className={inputClass}>
                <option value="">Alle Buchungen</option>
                {project.options.map((option) => <option key={option.id} value={option.id}>
                  {"  ".repeat(option.depth)}{option.label.split(" › ").at(-1)}{option.closed ? " (abgeschlossen)" : ""}
                </option>)}
              </select></div>}
            <button type="submit" className="rounded-lg bg-emerald-700 px-4 py-2.5 text-sm font-semibold text-white hover:bg-emerald-800">Anzeigen</button>
          </form>
        </div>
        <nav aria-label="Zeitraum-Vorlagen" className="mt-4 flex flex-wrap gap-2 text-sm">
          {rangePresets().map((preset) => {
            const active = preset.from === range.from && preset.to === range.to;
            return <Link key={preset.label} href={`/balance-sheet?${new URLSearchParams({ from: preset.from, to: preset.to, ...(project.selected ? { project: project.selected.id } : {}) })}`} aria-current={active ? "page" : undefined}
              className={`rounded-full border px-3 py-1 ${active ? "border-emerald-700 bg-emerald-50 font-medium text-emerald-800" : "border-slate-300 bg-white hover:bg-slate-50"}`}>{preset.label}</Link>;
          })}
        </nav>

        <div className="mt-4 space-y-2 text-sm">
          {range.capped && <p role="status" className="rounded-lg bg-amber-50 p-3 text-amber-800">Der Zeitraum ist auf {MAX_YEARS} Jahre begrenzt und wurde gekürzt.</p>}
          {data.currencies.length > 1 && <p role="status" className="rounded-lg bg-amber-50 p-3 text-amber-800">Es gibt Buchungen in mehreren Währungen ({data.currencies.join(", ")}). Sie werden ohne Umrechnung addiert.</p>}
          {project.selected && <p role="status" className="rounded-lg bg-slate-100 p-3 text-slate-700">
            Nur Buchungszeilen des Projekts{project.ids!.length > 1 && " und seiner Unterprojekte"}. Der Kapitaleinsatz ist berechnet: Er gleicht aus, was über deine übrigen Konten in das Projekt geflossen ist oder aus ihm entnommen wurde.
            Ungebuchte Transaktionen sind noch keinem Projekt zugeordnet und fehlen hier.
          </p>}
          {(data.unbookedTransactions > 0 || data.openJournals > 0) && <p role="status" className="rounded-lg bg-sky-50 p-3 text-sky-900">
            Bis zum Stichtag noch nicht vollständig: {data.unbookedTransactions > 0 && <>{data.unbookedTransactions} {data.unbookedTransactions === 1 ? "Transaktion ist" : "Transaktionen sind"} ungebucht und fehlen in den Salden</>}
            {data.unbookedTransactions > 0 && data.openJournals > 0 && ", "}
            {data.openJournals > 0 && <>{data.openJournals} {data.openJournals === 1 ? "Buchungssatz ist" : "Buchungssätze sind"} offen</>}.
            {" "}<Link href="/transactions" className="font-medium underline">Zu den Transaktionen</Link>
          </p>}
        </div>

        <BalanceSheetTable key={`${range.from}-${range.to}-${project.selected?.id ?? ""}`} from={range.from} to={range.to} currency={currency}
          accounts={data.accounts} partners={data.partners} values={data.values} capital={data.capital} project={project.selected?.id ?? null}
          back={`/balance-sheet?${new URLSearchParams({ from: range.from, to: range.to, ...(project.selected ? { project: project.selected.id } : {}) })}`} />
      </div>
    </main>
  );
}
