import type { Metadata } from "next";
import type { ReactNode } from "react";
import Link from "next/link";
import { notFound } from "next/navigation";
import { requireSession } from "@/lib/session";
import { REPORT_LINES_LIMIT, loadReportLines, reportLinesTitle } from "@/lib/report-lines";

export async function generateMetadata({ searchParams }: PageProps<"/report-lines">): Promise<Metadata> {
  const { user } = await requireSession();
  return { title: `${await reportLinesTitle(user.id, await searchParams)} | My Finances` };
}

const day = new Intl.DateTimeFormat("de-DE", { dateStyle: "medium", timeZone: "UTC" });
const month = new Intl.DateTimeFormat("de-DE", { month: "2-digit", year: "numeric", timeZone: "UTC" });
const number = new Intl.NumberFormat("de-DE", { minimumFractionDigits: 2, maximumFractionDigits: 2 });
const SOURCES = { MANUAL: "Manuell", FILE_IMPORT: "CSV-Import", API_IMPORT: "API-Import", BALANCE_ADJUSTMENT: "Saldoabgleich" };
const inputClass = "mt-1 rounded-lg border border-slate-300 bg-white px-3 py-2 text-sm outline-none focus:border-emerald-600 focus:ring-2 focus:ring-emerald-100";

const Id = ({ value }: { value: string }) => <span className="block select-all font-mono text-[11px] text-slate-400">{value}</span>;
const amount = (cents: number) => <span className={cents < 0 ? "text-red-700" : ""}>{number.format(cents / 100)}</span>;

/** Read-only list of the journal lines behind one cell of the income statement or balance sheet. */
export default async function ReportLinesPage({ searchParams }: PageProps<"/report-lines">) {
  const { user } = await requireSession();
  const search = await searchParams;
  const data = await loadReportLines(user.id, search);
  if (!data) notFound();

  const rawBack = Array.isArray(search.back) ? search.back[0] : search.back;
  const back = rawBack && /^\/(income-statement|balance-sheet)(\?|$)/.test(rawBack) ? rawBack : data.report === "balance" ? "/balance-sheet" : "/income-statement";
  const reportName = data.report === "balance" ? "Vermögensaufstellung" : "Erfolgsrechnung";
  const period = data.from ? `${day.format(new Date(data.from))} – ${day.format(new Date(data.to))}` : `alle Buchungen bis ${day.format(new Date(data.to))}`;
  const hidden = Object.entries(search).flatMap(([key, value]) => key === "from" || key === "to" || value === undefined ? [] : [[key, Array.isArray(value) ? value[0] : value] as const]);

  const head = "border-b border-slate-200 bg-slate-100 px-3 py-2 text-left font-medium whitespace-nowrap";
  const cell = "border-t border-slate-100 px-3 py-2 align-top";

  return (
    <main className="flex-1 bg-slate-50 px-6 py-10 text-slate-900">
      <div className="w-full">
        <Link href={back} className="text-sm text-emerald-700 hover:underline">← Zurück zur {reportName}</Link>
        <div className="mt-3 flex flex-wrap items-end justify-between gap-4">
          <div className="mr-auto">
            <h1 className="text-3xl font-semibold">
              {data.label}{data.partnerLabel && <span className="text-slate-500"> · {data.partnerLabel}</span>}
            </h1>
            <p className="mt-2 text-slate-600">
              Buchungszeilen aus der {reportName}, {period}{data.project && <> · Projekt {data.project.label}</>}.
              {" "}Summe wie im Bericht: <strong className={`tabular-nums ${data.total < 0 ? "text-red-700" : ""}`}>{number.format(data.total / 100)}</strong>
              {" "}({data.count} {data.count === 1 ? "Zeile" : "Zeilen"})
            </p>
          </div>
          <form method="get" className="flex flex-wrap items-end gap-3">
            {hidden.map(([key, value]) => <input key={key} type="hidden" name={key} value={value} />)}
            <div><label htmlFor="from" className="text-sm font-medium">Von</label><br />
              <input id="from" name="from" type="date" defaultValue={data.from ?? ""} className={inputClass} /></div>
            <div><label htmlFor="to" className="text-sm font-medium">Bis</label><br />
              <input id="to" name="to" type="date" required defaultValue={data.to} className={inputClass} /></div>
            <button type="submit" className="rounded-lg bg-emerald-700 px-4 py-2.5 text-sm font-semibold text-white hover:bg-emerald-800">Anzeigen</button>
          </form>
        </div>
        {data.report === "balance" && !data.from && <p className="mt-3 text-sm text-slate-500">
          Ein Saldo enthält alle Buchungen bis zum Stichtag. Setze „Von“, um nur die Bewegungen eines Zeitraums zu sehen.
        </p>}
        {data.count > data.lines.length && <p role="status" className="mt-3 rounded-lg bg-amber-50 p-3 text-sm text-amber-800">
          Es werden die ersten {REPORT_LINES_LIMIT} von {data.count} Zeilen angezeigt; die Summe oben enthält alle. Grenze den Zeitraum ein, um den Rest zu sehen.
        </p>}

        {data.lines.length === 0
          ? <p role="status" className="mt-6 rounded-xl border border-dashed border-slate-300 p-10 text-center text-sm text-slate-600">Keine Buchungszeilen gefunden.</p>
          : <div role="region" aria-label="Buchungszeilen" tabIndex={0} className="mt-6 max-h-[75vh] overflow-auto rounded-xl border border-slate-200 bg-white shadow-sm">
            <table className="w-max min-w-full border-separate border-spacing-0 text-sm">
              <thead className="sticky top-0 z-10 text-xs text-slate-600">
                <tr>
                  <th scope="col" className={head}>Datum</th>
                  <th scope="col" className={head}>Buchungssatz</th>
                  <th scope="col" className={head}>Zeile</th>
                  <th scope="col" className={head}>Art</th>
                  <th scope="col" className={head}>Konto</th>
                  <th scope="col" className={head}>Partner</th>
                  <th scope="col" className={head}>Projekt</th>
                  <th scope="col" className={head}>Buchungstext</th>
                  <th scope="col" className={head}>Transaktion</th>
                  <th scope="col" className={head}>Bucket</th>
                  <th scope="col" className={head}>Gegenpartei (Bank)</th>
                  <th scope="col" className={head}>Verwendungszweck</th>
                  <th scope="col" className={`${head} text-right`}>Betrag Transaktion</th>
                  <th scope="col" className={`${head} text-right`}>Soll</th>
                  <th scope="col" className={`${head} text-right`}>Haben</th>
                  <th scope="col" className={`${head} bg-slate-200/70 text-right`} title="Betrag, wie er in die Zelle des Berichts eingeht">Wert im Bericht</th>
                  <th scope="col" className={`${head} bg-slate-200/70 text-right`}>Kumuliert</th>
                </tr>
              </thead>
              <tbody>
                {data.lines.map((line) => {
                  const journal = line.journal;
                  const transaction = line.transaction;
                  const kinds: ReactNode[] = [];
                  if (line.isTransactionLine) kinds.push("Transaktionszeile");
                  else if (line.isClearingLine) kinds.push("Ausgleich Abgrenzung");
                  else if (journal.accrualOf) kinds.push("Abgrenzung");
                  else if (!journal.transaction) kinds.push("Freier Buchungssatz");
                  else kinds.push("Gegenbuchung");
                  if (line.spreadFrom && line.spreadTo) kinds.push(`verteilt ${month.format(line.spreadFrom)}–${month.format(line.spreadTo)}`);
                  return <tr key={line.id} className="hover:bg-emerald-50/40">
                    <td className={`${cell} whitespace-nowrap tabular-nums`}>{day.format(journal.date)}</td>
                    <td className={`${cell} whitespace-nowrap`}>
                      <Link href={`/journal/${journal.id}`} className="text-emerald-700 hover:underline">Nr. {journal.number}</Link>
                      <Id value={journal.id} />
                      {journal.accrualOf && <span className="block text-xs text-slate-500">
                        Abgrenzung zu <Link href={`/journal/${journal.accrualOf.id}`} className="text-emerald-700 hover:underline">Nr. {journal.accrualOf.number}</Link>
                      </span>}
                    </td>
                    <td className={`${cell} whitespace-nowrap`}>Nr. {line.number}<Id value={line.id} /></td>
                    <td className={`${cell} text-xs text-slate-600`}>{kinds.map((kind, index) => <span key={index} className="block whitespace-nowrap">{kind}</span>)}</td>
                    <td className={`${cell} whitespace-nowrap`}>{line.bookingAccount.name}</td>
                    <td className={`${cell} whitespace-nowrap`}>
                      {line.effectivePartner
                        ? <>{line.effectivePartner.name}<span className="block text-xs text-slate-500">{line.partnerSource === "line" ? "an der Zeile" : "Gegenpartei der Transaktion"}</span></>
                        : <span className="italic text-slate-500">Ohne Partner</span>}
                    </td>
                    <td className={`${cell} whitespace-nowrap`}>{line.project?.name ?? <span className="text-slate-300">–</span>}</td>
                    <td className={`${cell} min-w-48 max-w-80`}>
                      {journal.description ?? <span className="text-slate-400">–</span>}
                      {line.description && <span className="block text-xs text-slate-500">Zeile: {line.description}</span>}
                    </td>
                    <td className={`${cell} whitespace-nowrap`}>
                      {transaction ? <>
                        <Link href={`/transactions/${transaction.id}`} className="text-emerald-700 hover:underline">Nr. {transaction.number}</Link>
                        <span className="ml-1 text-xs text-slate-500">{day.format(transaction.occurredAt)} · {SOURCES[transaction.source]}</span>
                        <Id value={transaction.id} />
                      </> : <span className="text-slate-300">–</span>}
                    </td>
                    <td className={`${cell} whitespace-nowrap`}>{transaction?.bucket.name ?? <span className="text-slate-300">–</span>}</td>
                    <td className={`${cell} whitespace-nowrap`}>
                      {transaction ? <>
                        {transaction.counterpartyName ?? <span className="text-slate-400">–</span>}
                        {transaction.counterparty && <span className="block text-xs text-slate-500">Partner: {transaction.counterparty.name}</span>}
                      </> : <span className="text-slate-300">–</span>}
                    </td>
                    <td className={`${cell} min-w-48 max-w-96 text-slate-600`}>
                      {transaction?.description ?? <span className="text-slate-300">–</span>}
                      {transaction?.reference && <span className="block text-xs text-slate-500">Referenz: {transaction.reference}</span>}
                    </td>
                    <td className={`${cell} whitespace-nowrap text-right tabular-nums`}>
                      {transaction ? <>{amount(Math.round(transaction.amount.toNumber() * 100))} <span className="text-xs text-slate-500">{transaction.bucket.currency}</span></> : <span className="text-slate-300">–</span>}
                    </td>
                    <td className={`${cell} whitespace-nowrap text-right tabular-nums`}>{line.cents >= 0 ? number.format(line.cents / 100) : ""}</td>
                    <td className={`${cell} whitespace-nowrap text-right tabular-nums`}>{line.cents < 0 ? number.format(-line.cents / 100) : ""}</td>
                    <td className={`${cell} whitespace-nowrap bg-slate-50 text-right font-medium tabular-nums`}>{amount(line.effect)}</td>
                    <td className={`${cell} whitespace-nowrap bg-slate-50 text-right tabular-nums`}>{amount(line.running)}</td>
                  </tr>;
                })}
              </tbody>
              {data.count === data.lines.length && <tfoot>
                <tr className="bg-slate-100 font-semibold">
                  <th scope="row" colSpan={15} className="border-t-2 border-slate-300 px-3 py-2.5 text-left">Summe</th>
                  <td className="border-t-2 border-slate-300 px-3 py-2.5 text-right tabular-nums">{amount(data.total)}</td>
                  <td className="border-t-2 border-slate-300 px-3 py-2.5" />
                </tr>
              </tfoot>}
            </table>
          </div>}
      </div>
    </main>
  );
}
