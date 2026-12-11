import type { Metadata } from "next";
import Link from "next/link";
import { requireSession } from "@/lib/session";
import { prisma } from "@/lib/prisma";
import { isJournalBalanced } from "@/lib/journal";

export const metadata: Metadata = { title: "Buchungssätze | My Finances" };

const LIMIT = 500;
const day = new Intl.DateTimeFormat("de-DE", { dateStyle: "medium", timeZone: "UTC" });
const money = new Intl.NumberFormat("de-DE", { style: "currency", currency: "EUR" });

/** Journals without a transaction (freie Buchungssätze), e.g. receivables on the day they arise. */
export default async function JournalsPage() {
  const { user } = await requireSession();
  const journals = await prisma.journal.findMany({
    where: { ownerId: user.id, transactionId: null, accrualOfId: null },
    orderBy: [{ date: "desc" }, { number: "desc" }],
    take: LIMIT,
    select: {
      id: true, number: true, date: true, description: true,
      lines: {
        orderBy: { position: "asc" },
        select: { amount: true, isTransactionLine: true, bookingAccount: { select: { name: true } }, partner: { select: { name: true } } },
      },
    },
  });

  return (
    <main className="flex-1 bg-slate-50 px-6 py-10 text-slate-900">
      <div className="mx-auto max-w-6xl">
        <div className="flex flex-wrap items-end justify-between gap-4">
          <div>
            <h1 className="text-3xl font-semibold">Buchungssätze</h1>
            <p className="mt-2 max-w-3xl text-slate-600">
              Buchungen ohne Geldfluss, z. B. eine Forderung an den Arbeitgeber am Tag einer Dienstreise. Geht das Geld später ein, buchst du es in
              der Transaktion gegen das Forderungskonto. Buchungssätze von Transaktionen findest du bei der jeweiligen Transaktion.
            </p>
          </div>
          <Link href="/journal/new" className="rounded-lg bg-emerald-700 px-4 py-2.5 text-sm font-semibold text-white hover:bg-emerald-800">Neuer Buchungssatz</Link>
        </div>

        {journals.length === 0
          ? <p role="status" className="mt-8 rounded-xl border border-dashed border-slate-300 p-10 text-center text-sm text-slate-600">Du hast noch keine Buchungssätze ohne Transaktion.</p>
          : <div className="mt-6 overflow-x-auto rounded-xl border border-slate-200 bg-white shadow-sm">
            <table className="w-full min-w-[760px] text-sm">
              <thead className="bg-slate-50 text-left text-xs text-slate-500">
                <tr>
                  <th scope="col" className="px-4 py-3 font-medium">Nr.</th>
                  <th scope="col" className="px-4 py-3 font-medium">Datum</th>
                  <th scope="col" className="px-4 py-3 font-medium">Buchungstext</th>
                  <th scope="col" className="px-4 py-3 font-medium">Soll an Haben</th>
                  <th scope="col" className="px-4 py-3 text-right font-medium">Betrag</th>
                  <th scope="col" className="w-12 px-2 py-3"><span className="sr-only">Aktionen</span></th>
                </tr>
              </thead>
              <tbody>
                {journals.map((journal) => {
                  const debit = journal.lines.filter((line) => !line.amount.isNegative());
                  const credit = journal.lines.filter((line) => line.amount.isNegative());
                  const names = (lines: typeof debit) => [...new Set(lines.map((line) => line.bookingAccount.name + (line.partner ? ` (${line.partner.name})` : "")))].join(", ");
                  const total = debit.reduce((sum, line) => sum + line.amount.toNumber(), 0);
                  return <tr key={journal.id} className="border-t border-slate-100 hover:bg-slate-50">
                    <td className="px-4 py-3 tabular-nums"><Link href={`/journal/${journal.id}`} className="text-emerald-700 hover:underline">{journal.number}</Link></td>
                    <td className="whitespace-nowrap px-4 py-3 tabular-nums">{day.format(journal.date)}</td>
                    <td className="px-4 py-3">
                      <Link href={`/journal/${journal.id}`} className="hover:underline">{journal.description ?? "Ohne Buchungstext"}</Link>
                      {!isJournalBalanced(journal.lines) && <span className="ml-2 rounded-full bg-amber-50 px-2 py-0.5 text-xs font-semibold text-amber-800">Offen</span>}
                    </td>
                    <td className="px-4 py-3 text-slate-600">{names(debit)} <span className="text-slate-400">an</span> {names(credit)}</td>
                    <td className="px-4 py-3 text-right tabular-nums">{money.format(total)}</td>
                    <td className="px-2 py-3 text-right">
                      <Link href={`/journal/new?from=${journal.id}`} title="Als Vorlage für einen neuen Buchungssatz verwenden" aria-label={`Buchungssatz Nr. ${journal.number} kopieren`}
                        className="inline-flex rounded-lg p-1.5 text-slate-500 hover:bg-emerald-50 hover:text-emerald-700">
                        <svg aria-hidden="true" viewBox="0 0 20 20" fill="none" stroke="currentColor" strokeWidth="1.6" className="h-4 w-4">
                          <rect x="7" y="7" width="10" height="10" rx="2" />
                          <path d="M13 7V5a2 2 0 0 0-2-2H5a2 2 0 0 0-2 2v6a2 2 0 0 0 2 2h2" />
                        </svg>
                      </Link>
                    </td>
                  </tr>;
                })}
              </tbody>
            </table>
          </div>}
        {journals.length === LIMIT && <p className="mt-3 text-sm text-slate-500">Es werden die neuesten {LIMIT} Buchungssätze angezeigt.</p>}
      </div>
    </main>
  );
}
