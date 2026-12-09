import type { Metadata } from "next";
import Link from "next/link";
import { notFound } from "next/navigation";
import { requireSession } from "@/lib/session";
import { prisma } from "@/lib/prisma";
import { accrualSuggestions, isJournalBalanced, journalDifferenceCents, postingAccountOptions, postingAccountSelect } from "@/lib/journal";
import { JournalEditor } from "./journal-editor";

export const metadata: Metadata = { title: "Buchungssatz | My Finances" };

const day = new Intl.DateTimeFormat("de-DE", { dateStyle: "long", timeZone: "UTC" });

const lineSelect = {
  id: true, amount: true, description: true, isTransactionLine: true, isClearingLine: true, bookingAccountId: true, partnerId: true,
  bookingAccount: { select: { name: true } },
  partner: { select: { name: true } },
} as const;
const lineOrder = [{ isTransactionLine: "desc" as const }, { position: "asc" as const }];
const transactionSelect = {
  id: true, number: true, amount: true, occurredAt: true, description: true, counterpartyName: true, counterpartyId: true,
  bucket: { select: { name: true, currency: true } },
  balanceCheckpoint: { select: { id: true } },
} as const;

export default async function JournalPage({ params }: PageProps<"/journal/[id]">) {
  const { user } = await requireSession();
  const { id } = await params;
  const [journal, accounts, partners] = await Promise.all([
    prisma.journal.findFirst({
      where: { id, ownerId: user.id },
      select: {
        id: true, number: true, date: true, description: true, updatedAt: true,
        transaction: { select: transactionSelect },
        lines: { orderBy: lineOrder, select: lineSelect },
        accrualOf: { select: { id: true, number: true, date: true, transaction: { select: transactionSelect } } },
        accruals: { orderBy: { number: "asc" }, take: 1, select: { id: true, number: true, date: true, lines: { orderBy: lineOrder, select: lineSelect } } },
      },
    }),
    prisma.bookingAccount.findMany({ where: { ownerId: user.id }, select: postingAccountSelect }),
    prisma.partner.findMany({ where: { ownerId: user.id }, orderBy: { name: "asc" }, select: { id: true, name: true, type: true } }),
  ]);
  if (!journal) notFound();

  const transaction = journal.transaction ?? journal.accrualOf?.transaction ?? null;
  const currency = transaction?.bucket.currency ?? "EUR";
  const money = new Intl.NumberFormat("de-DE", { style: "currency", currency });
  const balanced = isJournalBalanced(journal.lines);
  const difference = journalDifferenceCents(journal.lines) / 100;
  const title = transaction
    ? transaction.balanceCheckpoint ? transaction.description ?? "Saldoabgleich" : transaction.counterpartyName ?? "Ohne Partner"
    : journal.description ?? "Buchungssatz";
  const parent = journal.accrualOf;
  const accrual = journal.accruals[0] ?? null;
  const backHref = parent ? `/journal/${parent.id}` : transaction ? `/transactions/${transaction.id}` : "/transactions";
  const backLabel = parent ? `Buchungssatz Nr. ${parent.number}` : transaction ? `Transaktion Nr. ${transaction.number}` : "Transaktionen";

  const options = postingAccountOptions(accounts);
  const known = new Set(options.map((option) => option.id));
  // The user's counter lines live in the accrual journal when there is one.
  const counterLines = (accrual ?? journal).lines.filter((line) => !line.isTransactionLine && !line.isClearingLine);
  const clearingLine = journal.lines.find((line) => line.isClearingLine);
  // Accounts archived after booking stay visible so the line can be reassigned.
  const unavailable = [...counterLines, ...(clearingLine ? [clearingLine] : [])]
    .filter((line) => !known.has(line.bookingAccountId))
    .map((line) => ({ id: line.bookingAccountId, label: `${line.bookingAccount.name} (nicht mehr bebuchbar)` }));
  const transactionLine = journal.lines.find((line) => line.isTransactionLine);

  return (
    <main className="flex-1 bg-slate-50 px-6 py-10 text-slate-900">
      <div className="mx-auto max-w-6xl">
        <Link href={backHref} className="text-sm text-emerald-700 hover:underline">← {backLabel}</Link>
        <section className="mt-4 rounded-xl border border-slate-200 bg-white p-6 shadow-sm">
          <div className="flex flex-wrap items-start justify-between gap-4">
            <div className="min-w-0">
              <p className="text-sm text-slate-500">
                {parent ? "Abgrenzungsbuchung" : "Buchungssatz"} Nr. {journal.number} · {day.format(journal.date)}{transaction && <> · {transaction.bucket.name}</>}
              </p>
              <h1 className="mt-1 break-words text-2xl font-semibold">{title}</h1>
              {transaction?.description && !transaction.balanceCheckpoint && <p className="mt-2 line-clamp-3 whitespace-pre-wrap break-words text-sm text-slate-600">{transaction.description}</p>}
              {accrual && <p className="mt-2 text-sm text-slate-600">
                Abweichendes Leistungsdatum {day.format(accrual.date)}: die Gegenbuchungen stehen in der{" "}
                <Link href={`/journal/${accrual.id}`} className="text-emerald-700 hover:underline">Abgrenzungsbuchung Nr. {accrual.number}</Link>.
              </p>}
            </div>
            <div className="text-right">
              {transaction && <p className={`text-3xl font-semibold tabular-nums ${transaction.amount.isNegative() ? "text-red-700" : "text-emerald-700"}`}>{money.format(transaction.amount.toNumber())}</p>}
              <p className={`mt-2 inline-block rounded-full px-3 py-1 text-xs font-semibold ${balanced ? "bg-emerald-50 text-emerald-800" : "bg-amber-50 text-amber-800"}`}>
                {balanced ? "✓ Gebucht" : `Offen · Differenz ${money.format(Math.abs(difference))}`}
              </p>
            </div>
          </div>
        </section>

        <section className="mt-6 rounded-xl border border-slate-200 bg-white p-6 shadow-sm" aria-labelledby="journal-lines">
          <h2 id="journal-lines" className="text-lg font-semibold">Buchungszeilen</h2>
          {parent
            ? <>
              <p className="mt-2 text-sm text-slate-600">
                Diese Buchung ordnet die Gegenbuchungen dem Leistungsdatum zu und wird automatisch aus dem{" "}
                <Link href={`/journal/${parent.id}`} className="text-emerald-700 hover:underline">Buchungssatz Nr. {parent.number}</Link>{" "}
                vom {day.format(parent.date)} erzeugt. Änderungen nimmst du dort vor.
              </p>
              <LinesTable lines={journal.lines} money={money} currency={currency} />
            </>
            : <JournalEditor
              key={journal.updatedAt.toISOString()}
              journalId={journal.id}
              currency={currency}
              description={journal.description}
              descriptionPlaceholder={transaction?.description ?? ""}
              transactionLine={transactionLine ? { accountLabel: transactionLine.bookingAccount.name, amount: transactionLine.amount.toFixed(2) } : null}
              paymentDay={journal.transaction ? journal.transaction.occurredAt.toISOString().slice(0, 10) : null}
              accrual={accrual && clearingLine ? { date: accrual.date.toISOString().slice(0, 10), accountId: clearingLine.bookingAccountId } : null}
              accrualSuggestions={accrualSuggestions(accounts, options)}
              lines={counterLines.map((line) => ({ accountId: line.bookingAccountId, amount: line.amount.toFixed(2), description: line.description, partnerId: line.partnerId }))}
              partners={partners}
              defaultPartnerId={transaction?.counterpartyId ?? null}
              options={options}
              unavailable={unavailable}
              backHref={backHref}
            />}
        </section>
      </div>
    </main>
  );
}

function LinesTable({ lines, money, currency }: {
  lines: { id: string; amount: { isNegative(): boolean; abs(): { toNumber(): number } }; description: string | null; isClearingLine: boolean; bookingAccount: { name: string }; partner: { name: string } | null }[];
  money: Intl.NumberFormat;
  currency: string;
}) {
  return (
    <div className="mt-4 overflow-x-auto">
      <table className="w-full min-w-[640px] text-sm">
        <thead className="text-left text-xs text-slate-500">
          <tr>
            <th scope="col" className="py-2 pr-3 font-medium">Konto</th>
            <th scope="col" className="py-2 pr-3 font-medium">Partner</th>
            <th scope="col" className="py-2 pr-3 font-medium">Text</th>
            <th scope="col" className="w-32 py-2 pr-3 text-right font-medium">Soll ({currency})</th>
            <th scope="col" className="w-32 py-2 text-right font-medium">Haben ({currency})</th>
          </tr>
        </thead>
        <tbody className="tabular-nums">
          {lines.map((line) => <tr key={line.id} className={`border-t border-slate-100 ${line.isClearingLine ? "bg-slate-50" : ""}`}>
            <td className="py-2 pr-3">{line.bookingAccount.name}{line.isClearingLine && <span className="ml-2 rounded bg-slate-200 px-1.5 py-0.5 text-xs text-slate-600">Abgrenzung</span>}</td>
            <td className="py-2 pr-3">{line.partner?.name}</td>
            <td className="py-2 pr-3 text-slate-600">{line.description}</td>
            <td className="py-2 pr-3 text-right">{line.amount.isNegative() ? "" : money.format(line.amount.abs().toNumber())}</td>
            <td className="py-2 text-right">{line.amount.isNegative() ? money.format(line.amount.abs().toNumber()) : ""}</td>
          </tr>)}
        </tbody>
      </table>
    </div>
  );
}
