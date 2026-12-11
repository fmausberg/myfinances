import type { Metadata } from "next";
import Link from "next/link";
import { notFound } from "next/navigation";
import { requireSession } from "@/lib/session";
import { prisma } from "@/lib/prisma";
import {
  accrualCase, accrualSuggestions, collectEditorLines, isJournalBalanced, journalDifferenceCents, postingAccountOptions, postingAccountSelect, storedSplitSelect,
  type AccrualCase,
} from "@/lib/journal";
import { splitShareSuggestions } from "@/lib/split";
import { loadProjectParticipants } from "@/lib/project-service";
import { projectOptions, projectSelect } from "@/lib/project";
import { suggestJournalLines } from "@/lib/journal-suggestions";
import { JournalEditor } from "./journal-editor";

export async function generateMetadata({ params }: PageProps<"/journal/[id]">): Promise<Metadata> {
  const { user } = await requireSession();
  const { id } = await params;
  const journal = await prisma.journal.findFirst({ where: { id, ownerId: user.id }, select: { number: true } });
  return { title: `${journal ? `Buchungssatz #${journal.number}` : "Buchungssatz"} | My Finances` };
}

const day = new Intl.DateTimeFormat("de-DE", { dateStyle: "long", timeZone: "UTC" });
const shortDay = new Intl.DateTimeFormat("de-DE", { dateStyle: "medium", timeZone: "UTC" });
const isoDay = (date: Date) => date.toISOString().slice(0, 10);

const lineSelect = {
  id: true, amount: true, description: true, isTransactionLine: true, isClearingLine: true, bookingAccountId: true, partnerId: true,
  projectId: true, position: true, spreadFrom: true, spreadTo: true, purposeAccountId: true, splitId: true,
  bookingAccount: { select: { name: true } },
  purposeAccount: { select: { name: true } },
  partner: { select: { name: true } },
  project: { select: { name: true } },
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
  const [journal, accounts, partners, projects, participants] = await Promise.all([
    prisma.journal.findFirst({
      where: { id, ownerId: user.id },
      select: {
        id: true, number: true, date: true, description: true, updatedAt: true,
        transaction: { select: transactionSelect },
        lines: { orderBy: lineOrder, select: lineSelect },
        splits: { select: storedSplitSelect },
        accrualOf: { select: { id: true, number: true, date: true, transaction: { select: transactionSelect } } },
        accruals: { orderBy: [{ date: "asc" }, { number: "asc" }], select: { id: true, number: true, date: true, lines: { orderBy: lineOrder, select: lineSelect } } },
      },
    }),
    prisma.bookingAccount.findMany({ where: { ownerId: user.id }, select: postingAccountSelect }),
    prisma.partner.findMany({ where: { ownerId: user.id }, orderBy: { name: "asc" }, select: { id: true, name: true, type: true } }),
    prisma.project.findMany({ where: { ownerId: user.id }, select: projectSelect }),
    loadProjectParticipants(user.id),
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
  const accruals = journal.accruals;
  const backHref = parent ? `/journal/${parent.id}` : transaction ? `/transactions/${transaction.id}` : "/journal";
  const backLabel = parent ? `Buchungssatz Nr. ${parent.number}` : transaction ? `Transaktion Nr. ${transaction.number}` : "Buchungssätze";

  const options = postingAccountOptions(accounts);
  const known = new Set(options.map((option) => option.id));
  const paymentDay = journal.transaction ? isoDay(journal.transaction.occurredAt) : null;
  // The user's counter lines are spread over this journal and its accrual journals.
  const isCounter = (line: { isTransactionLine: boolean; isClearingLine: boolean }) => !line.isTransactionLine && !line.isClearingLine;
  const pieces = [
    ...journal.lines.filter(isCounter).map((line) => ({ line, day: null as string | null })),
    ...accruals.flatMap((accrual) => accrual.lines.filter(isCounter).map((line) => ({ line, day: isoDay(accrual.date) }))),
  ];
  const editorLines = collectEditorLines(pieces, journal.splits);
  // Clearing account per accrual case, as last saved.
  const accrualAccounts: Partial<Record<AccrualCase, string>> = {};
  for (const accrual of accruals) {
    const clearing = accrual.lines.find((line) => line.isClearingLine);
    const net = journalDifferenceCents(accrual.lines.filter(isCounter));
    if (clearing && paymentDay && net !== 0) accrualAccounts[accrualCase(net > 0, isoDay(accrual.date), paymentDay)] ??= clearing.bookingAccountId;
  }
  // Accounts archived after booking stay visible so the line can be reassigned.
  const accountNames = new Map(accounts.map((account) => [account.id, account.name]));
  const usedIds = [
    ...pieces.map((piece) => piece.line.bookingAccountId), ...accruals.flatMap((accrual) => accrual.lines.filter((line) => line.isClearingLine).map((line) => line.bookingAccountId)),
    ...journal.splits.flatMap((split) => [split.bookingAccountId, split.shareAccountId]),
    ...editorLines.flatMap((line) => (line.purposeAccountId ? [line.purposeAccountId] : [])),
  ];
  const unavailable = [...new Set(usedIds)]
    .filter((accountId) => !known.has(accountId))
    .map((accountId) => ({ id: accountId, label: `${accountNames.get(accountId) ?? "Unbekanntes Konto"} (nicht mehr bebuchbar)` }));
  const transactionLine = journal.lines.find((line) => line.isTransactionLine);
  // A transaction booked for the first time starts with the counter lines of a similar booking.
  const suggestions = journal.transaction && !journal.transaction.balanceCheckpoint && editorLines.length === 0
    ? await suggestJournalLines(user.id, journal.transaction.id)
    : [];

  return (
    <main className="flex-1 bg-slate-50 px-6 py-10 text-slate-900">
      <div className="mx-auto w-full">
        <Link href={backHref} className="text-sm text-emerald-700 hover:underline">← {backLabel}</Link>
        <section className="mt-4 rounded-xl border border-slate-200 bg-white p-6 shadow-sm">
          <div className="flex flex-wrap items-start justify-between gap-4">
            <div className="min-w-0">
              <p className="text-sm text-slate-500">
                {parent ? "Abgrenzungsbuchung" : "Buchungssatz"} Nr. {journal.number} · {day.format(journal.date)}{transaction && <> · {transaction.bucket.name}</>}
              </p>
              <h1 className="mt-1 break-words text-2xl font-semibold">{title}</h1>
              {transaction?.description && !transaction.balanceCheckpoint && <p className="mt-2 line-clamp-3 whitespace-pre-wrap break-words text-sm text-slate-600">{transaction.description}</p>}
              {accruals.length > 0 && <p className="mt-2 text-sm text-slate-600">
                Gegenbuchungen mit abweichendem Leistungsdatum stehen in {accruals.length === 1 ? "der Abgrenzungsbuchung" : "den Abgrenzungsbuchungen"}{" "}
                {accruals.map((accrual, index) => <span key={accrual.id}>
                  {index > 0 && ", "}
                  <Link href={`/journal/${accrual.id}`} className="text-emerald-700 hover:underline">Nr. {accrual.number}</Link> ({shortDay.format(accrual.date)})
                </span>)}.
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
              date={transaction ? null : isoDay(journal.date)}
              currency={currency}
              description={journal.description}
              descriptionPlaceholder={transaction?.description ?? ""}
              transactionLine={transactionLine ? { accountLabel: transactionLine.bookingAccount.name, amount: transactionLine.amount.toFixed(2) } : null}
              paymentDay={paymentDay}
              accrualAccounts={accrualAccounts}
              accrualSuggestions={accrualSuggestions(accounts, options)}
              shareSuggestions={splitShareSuggestions(accounts, options)}
              projectParticipants={participants}
              lines={editorLines}
              suggestions={suggestions}
              partners={partners}
              projects={projectOptions(projects)}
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
  lines: {
    id: string; amount: { isNegative(): boolean; abs(): { toNumber(): number } }; description: string | null; isClearingLine: boolean;
    bookingAccount: { name: string }; partner: { name: string } | null; project: { name: string } | null; purposeAccount: { name: string } | null;
  }[];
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
            <th scope="col" className="py-2 pr-3 font-medium">Projekt</th>
            <th scope="col" className="py-2 pr-3 font-medium">Text</th>
            <th scope="col" className="w-32 py-2 pr-3 text-right font-medium">Soll ({currency})</th>
            <th scope="col" className="w-32 py-2 text-right font-medium">Haben ({currency})</th>
          </tr>
        </thead>
        <tbody className="tabular-nums">
          {lines.map((line) => <tr key={line.id} className={`border-t border-slate-100 ${line.isClearingLine ? "bg-slate-50" : ""}`}>
            <td className="py-2 pr-3">{line.bookingAccount.name}{line.isClearingLine && <span className="ml-2 rounded bg-slate-200 px-1.5 py-0.5 text-xs text-slate-600">Abgrenzung</span>}</td>
            <td className="py-2 pr-3">{line.partner?.name}</td>
            <td className="py-2 pr-3">{line.project?.name}</td>
            <td className="py-2 pr-3 text-slate-600">
              {line.description}
              {line.purposeAccount && <span className="block text-xs text-slate-500">Zweck: {line.purposeAccount.name}</span>}
            </td>
            <td className="py-2 pr-3 text-right">{line.amount.isNegative() ? "" : money.format(line.amount.abs().toNumber())}</td>
            <td className="py-2 text-right">{line.amount.isNegative() ? money.format(line.amount.abs().toNumber()) : ""}</td>
          </tr>)}
        </tbody>
      </table>
    </div>
  );
}

