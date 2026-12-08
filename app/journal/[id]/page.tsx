import type { Metadata } from "next";
import Link from "next/link";
import { notFound } from "next/navigation";
import { requireSession } from "@/lib/session";
import { prisma } from "@/lib/prisma";
import { isJournalBalanced, journalDifferenceCents, postingAccountOptions, postingAccountSelect } from "@/lib/journal";
import { JournalEditor } from "./journal-editor";

export const metadata: Metadata = { title: "Buchungssatz | My Finances" };

const day = new Intl.DateTimeFormat("de-DE", { dateStyle: "long", timeZone: "UTC" });

export default async function JournalPage({ params }: PageProps<"/journal/[id]">) {
  const { user } = await requireSession();
  const { id } = await params;
  const [journal, accounts] = await Promise.all([
    prisma.journal.findFirst({
      where: { id, ownerId: user.id },
      select: {
        id: true, number: true, date: true, description: true, updatedAt: true,
        transaction: {
          select: {
            id: true, number: true, amount: true, description: true, counterpartyName: true,
            bucket: { select: { name: true, currency: true } },
            balanceCheckpoint: { select: { id: true } },
          },
        },
        lines: {
          orderBy: [{ isTransactionLine: "desc" }, { position: "asc" }],
          select: { amount: true, description: true, isTransactionLine: true, bookingAccountId: true, bookingAccount: { select: { name: true } } },
        },
      },
    }),
    prisma.bookingAccount.findMany({ where: { ownerId: user.id }, select: postingAccountSelect }),
  ]);
  if (!journal) notFound();

  const transaction = journal.transaction;
  const currency = transaction?.bucket.currency ?? "EUR";
  const money = new Intl.NumberFormat("de-DE", { style: "currency", currency });
  const options = postingAccountOptions(accounts);
  const known = new Set(options.map((option) => option.id));
  // Accounts archived after booking stay visible so the line can be reassigned.
  const unavailable = journal.lines
    .filter((line) => !line.isTransactionLine && !known.has(line.bookingAccountId))
    .map((line) => ({ id: line.bookingAccountId, label: `${line.bookingAccount.name} (nicht mehr bebuchbar)` }));
  const transactionLine = journal.lines.find((line) => line.isTransactionLine);
  const balanced = isJournalBalanced(journal.lines);
  const difference = journalDifferenceCents(journal.lines) / 100;
  const backHref = transaction ? `/transactions/${transaction.id}` : "/transactions";
  const title = transaction
    ? transaction.balanceCheckpoint ? transaction.description ?? "Saldoabgleich" : transaction.counterpartyName ?? "Ohne Partner"
    : journal.description ?? "Buchungssatz";

  return (
    <main className="flex-1 bg-slate-50 px-6 py-10 text-slate-900">
      <div className="mx-auto max-w-6xl">
        <Link href={backHref} className="text-sm text-emerald-700 hover:underline">← {transaction ? `Transaktion Nr. ${transaction.number}` : "Transaktionen"}</Link>
        <section className="mt-4 rounded-xl border border-slate-200 bg-white p-6 shadow-sm">
          <div className="flex flex-wrap items-start justify-between gap-4">
            <div className="min-w-0">
              <p className="text-sm text-slate-500">Buchungssatz Nr. {journal.number} · {day.format(journal.date)}{transaction && <> · {transaction.bucket.name}</>}</p>
              <h1 className="mt-1 break-words text-2xl font-semibold">{title}</h1>
              {transaction?.description && !transaction.balanceCheckpoint && <p className="mt-2 line-clamp-3 whitespace-pre-wrap break-words text-sm text-slate-600">{transaction.description}</p>}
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
          <JournalEditor
            key={journal.updatedAt.toISOString()}
            journalId={journal.id}
            currency={currency}
            description={journal.description}
            descriptionPlaceholder={transaction?.description ?? ""}
            transactionLine={transactionLine ? { accountLabel: transactionLine.bookingAccount.name, amount: transactionLine.amount.toFixed(2) } : null}
            lines={journal.lines.filter((line) => !line.isTransactionLine).map((line) => ({
              accountId: line.bookingAccountId, amount: line.amount.toFixed(2), description: line.description,
            }))}
            options={options}
            unavailable={unavailable}
            backHref={backHref}
          />
        </section>
      </div>
    </main>
  );
}
