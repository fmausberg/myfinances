import type { Metadata } from "next";
import Link from "next/link";
import { requireSession } from "@/lib/session";
import { MAX_YEARS, readRange } from "@/lib/income-statement";
import { loadBalanceSheet } from "@/lib/balance-sheet";
import { rangePresets } from "@/lib/report-periods";
import { BalanceSheetTable } from "./balance-sheet-table";

export const metadata: Metadata = { title: "Vermögensaufstellung | My Finances" };

const inputClass = "mt-1 rounded-lg border border-slate-300 bg-white px-3 py-2 text-sm outline-none focus:border-emerald-600 focus:ring-2 focus:ring-emerald-100";
const day = new Intl.DateTimeFormat("de-DE", { dateStyle: "medium", timeZone: "UTC" });

export default async function BalanceSheetPage({ searchParams }: PageProps<"/balance-sheet">) {
  const { user } = await requireSession();
  const { from: rawFrom, to: rawTo } = await searchParams;
  const range = readRange(rawFrom, rawTo);
  const data = await loadBalanceSheet(user.id, range.from, range.to);
  const currency = data.currencies.length === 1 ? data.currencies[0] : "EUR";

  return (
    <main className="flex-1 bg-slate-50 px-6 py-10 text-slate-900">
      <div className="mx-auto max-w-7xl">
        <div className="flex flex-wrap items-end justify-between gap-4">
          <div className="mr-auto">
            <h1 className="text-3xl font-semibold">Vermögensaufstellung</h1>
            <p className="mt-2 text-slate-600">Vermögen, Verbindlichkeiten und Eigenkapital vom {day.format(new Date(range.from))} bis {day.format(new Date(range.to))}, jeweils zum Ende der Periode · Beträge in {currency}</p>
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
          {rangePresets().map((preset) => {
            const active = preset.from === range.from && preset.to === range.to;
            return <Link key={preset.label} href={`/balance-sheet?${new URLSearchParams({ from: preset.from, to: preset.to })}`} aria-current={active ? "page" : undefined}
              className={`rounded-full border px-3 py-1 ${active ? "border-emerald-700 bg-emerald-50 font-medium text-emerald-800" : "border-slate-300 bg-white hover:bg-slate-50"}`}>{preset.label}</Link>;
          })}
        </nav>

        <div className="mt-4 space-y-2 text-sm">
          {range.capped && <p role="status" className="rounded-lg bg-amber-50 p-3 text-amber-800">Der Zeitraum ist auf {MAX_YEARS} Jahre begrenzt und wurde gekürzt.</p>}
          {data.currencies.length > 1 && <p role="status" className="rounded-lg bg-amber-50 p-3 text-amber-800">Es gibt Buchungen in mehreren Währungen ({data.currencies.join(", ")}). Sie werden ohne Umrechnung addiert.</p>}
          {(data.unbookedTransactions > 0 || data.openJournals > 0) && <p role="status" className="rounded-lg bg-sky-50 p-3 text-sky-900">
            Bis zum Stichtag noch nicht vollständig: {data.unbookedTransactions > 0 && <>{data.unbookedTransactions} {data.unbookedTransactions === 1 ? "Transaktion ist" : "Transaktionen sind"} ungebucht und fehlen in den Salden</>}
            {data.unbookedTransactions > 0 && data.openJournals > 0 && ", "}
            {data.openJournals > 0 && <>{data.openJournals} {data.openJournals === 1 ? "Buchungssatz ist" : "Buchungssätze sind"} offen</>}.
            {" "}<Link href="/transactions" className="font-medium underline">Zu den Transaktionen</Link>
          </p>}
        </div>

        <BalanceSheetTable key={`${range.from}-${range.to}`} from={range.from} to={range.to} currency={currency}
          accounts={data.accounts} partners={data.partners} values={data.values} />
      </div>
    </main>
  );
}
