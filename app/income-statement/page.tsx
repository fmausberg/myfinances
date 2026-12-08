import type { Metadata } from "next";
import Link from "next/link";
import { requireSession } from "@/lib/session";
import { MAX_YEARS, loadIncomeStatement, readRange } from "@/lib/income-statement";
import { IncomeStatementTable } from "./income-statement-table";

export const metadata: Metadata = { title: "Erfolgsrechnung | My Finances" };

const inputClass = "mt-1 rounded-lg border border-slate-300 bg-white px-3 py-2 text-sm outline-none focus:border-emerald-600 focus:ring-2 focus:ring-emerald-100";
const day = new Intl.DateTimeFormat("de-DE", { dateStyle: "medium", timeZone: "UTC" });

function iso(date: Date) {
  return date.toISOString().slice(0, 10);
}

function presets() {
  const now = new Date();
  const year = now.getUTCFullYear();
  const month = now.getUTCMonth();
  return [
    { label: "Dieses Jahr", from: iso(new Date(Date.UTC(year, 0, 1))), to: iso(new Date(Date.UTC(year, 11, 31))) },
    { label: "Letztes Jahr", from: iso(new Date(Date.UTC(year - 1, 0, 1))), to: iso(new Date(Date.UTC(year - 1, 11, 31))) },
    { label: "Dieser Monat", from: iso(new Date(Date.UTC(year, month, 1))), to: iso(new Date(Date.UTC(year, month + 1, 0))) },
    { label: "Letzte 12 Monate", from: iso(new Date(Date.UTC(year, month - 11, 1))), to: iso(new Date(Date.UTC(year, month + 1, 0))) },
  ];
}

export default async function IncomeStatementPage({ searchParams }: PageProps<"/income-statement">) {
  const { user } = await requireSession();
  const { from: rawFrom, to: rawTo } = await searchParams;
  const range = readRange(rawFrom, rawTo);
  const data = await loadIncomeStatement(user.id, range.from, range.to);
  const currency = data.currencies.length === 1 ? data.currencies[0] : "EUR";

  return (
    <main className="flex-1 bg-slate-50 px-6 py-10 text-slate-900">
      <div className="mx-auto max-w-7xl">
        <div className="flex flex-wrap items-end justify-between gap-4">
          <div className="mr-auto">
            <h1 className="text-3xl font-semibold">Erfolgsrechnung</h1>
            <p className="mt-2 text-slate-600">Erträge und Aufwendungen vom {day.format(new Date(range.from))} bis {day.format(new Date(range.to))} · Beträge in {currency}</p>
          </div>
          <form method="get" className="flex flex-wrap items-end gap-3">
            <div><label htmlFor="from" className="text-sm font-medium">Von</label><br />
              <input id="from" name="from" type="date" required defaultValue={range.from} className={inputClass} /></div>
            <div><label htmlFor="to" className="text-sm font-medium">Bis</label><br />
              <input id="to" name="to" type="date" required defaultValue={range.to} className={inputClass} /></div>
            <button type="submit" className="rounded-lg bg-emerald-700 px-4 py-2.5 text-sm font-semibold text-white hover:bg-emerald-800">Anzeigen</button>
          </form>
        </div>
        <nav aria-label="Zeitraum-Vorlagen" className="mt-4 flex flex-wrap gap-2 text-sm">
          {presets().map((preset) => {
            const active = preset.from === range.from && preset.to === range.to;
            return <Link key={preset.label} href={`/income-statement?${new URLSearchParams({ from: preset.from, to: preset.to })}`} aria-current={active ? "page" : undefined}
              className={`rounded-full border px-3 py-1 ${active ? "border-emerald-700 bg-emerald-50 font-medium text-emerald-800" : "border-slate-300 bg-white hover:bg-slate-50"}`}>{preset.label}</Link>;
          })}
        </nav>

        <div className="mt-4 space-y-2 text-sm">
          {range.capped && <p role="status" className="rounded-lg bg-amber-50 p-3 text-amber-800">Der Zeitraum ist auf {MAX_YEARS} Jahre begrenzt und wurde gekürzt.</p>}
          {data.currencies.length > 1 && <p role="status" className="rounded-lg bg-amber-50 p-3 text-amber-800">Im Zeitraum gibt es Buchungen in mehreren Währungen ({data.currencies.join(", ")}). Sie werden ohne Umrechnung addiert.</p>}
          {(data.unbookedTransactions > 0 || data.openJournals > 0) && <p role="status" className="rounded-lg bg-sky-50 p-3 text-sky-900">
            Noch nicht vollständig: {data.unbookedTransactions > 0 && <>{data.unbookedTransactions} {data.unbookedTransactions === 1 ? "Transaktion ist" : "Transaktionen sind"} ungebucht</>}
            {data.unbookedTransactions > 0 && data.openJournals > 0 && ", "}
            {data.openJournals > 0 && <>{data.openJournals} {data.openJournals === 1 ? "Buchungssatz ist" : "Buchungssätze sind"} offen</>}.
            {" "}<Link href="/transactions" className="font-medium underline">Zu den Transaktionen</Link>
          </p>}
        </div>

        <IncomeStatementTable key={`${range.from}-${range.to}`} from={range.from} to={range.to} currency={currency} accounts={data.accounts} values={data.values} />
      </div>
    </main>
  );
}
