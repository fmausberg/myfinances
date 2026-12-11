import type { Metadata } from "next";
import Link from "next/link";
import { requireSession } from "@/lib/session";
import { prisma } from "@/lib/prisma";
import { accrualSuggestions, collectEditorLines, postingAccountOptions, postingAccountSelect, storedSplitSelect } from "@/lib/journal";
import { projectOptions, projectSelect } from "@/lib/project";
import { loadProjectParticipants } from "@/lib/project-service";
import { loadProjectSettlement } from "@/lib/project-settlement";
import { splitShareSuggestions } from "@/lib/split";
import { JournalEditor } from "../[id]/journal-editor";

export const metadata: Metadata = { title: "Neuer Buchungssatz | My Finances" };

const isoDay = (date: Date) => date.toISOString().slice(0, 10);
const copyLineSelect = {
  id: true, amount: true, description: true, isTransactionLine: true, isClearingLine: true, bookingAccountId: true, partnerId: true,
  projectId: true, position: true, spreadFrom: true, spreadTo: true, purposeAccountId: true, splitId: true,
} as const;
const lineOrder = [{ isTransactionLine: "desc" as const }, { position: "asc" as const }];

export default async function NewJournalPage({ searchParams }: PageProps<"/journal/new">) {
  const { user } = await requireSession();
  const { from, settle } = await searchParams;
  const [accounts, partners, projects, participants, source, settlement] = await Promise.all([
    prisma.bookingAccount.findMany({ where: { ownerId: user.id }, select: postingAccountSelect }),
    prisma.partner.findMany({ where: { ownerId: user.id }, orderBy: { name: "asc" }, select: { id: true, name: true, type: true } }),
    prisma.project.findMany({ where: { ownerId: user.id }, select: projectSelect }),
    loadProjectParticipants(user.id),
    // Only free journals (without a transaction) serve as a template.
    typeof from === "string" && from
      ? prisma.journal.findFirst({
        where: { id: from, ownerId: user.id, transactionId: null, accrualOfId: null },
        select: {
          number: true, date: true, description: true,
          lines: { orderBy: lineOrder, select: copyLineSelect },
          splits: { select: storedSplitSelect },
          accruals: { select: { date: true, lines: { orderBy: lineOrder, select: copyLineSelect } } },
        },
      })
      : null,
    // Abrechnung of a project: nets each partner's open items to one receivable or liability.
    typeof settle === "string" && settle ? loadProjectSettlement(user.id, settle) : null,
  ]);
  const options = postingAccountOptions(accounts);

  // The template's lines are rebuilt exactly as its own editor shows them: splits, spreads and service dates included.
  const isCounter = (line: { isTransactionLine: boolean; isClearingLine: boolean }) => !line.isTransactionLine && !line.isClearingLine;
  const pieces = source
    ? [
      ...source.lines.filter(isCounter).map((line) => ({ line, day: null as string | null })),
      ...source.accruals.flatMap((accrual) => accrual.lines.filter(isCounter).map((line) => ({ line, day: isoDay(accrual.date) }))),
    ]
    : [];
  const lines = settlement ? settlement.draft.lines : source ? collectEditorLines(pieces, source.splits) : [];
  // Accounts archived since stay visible so the copied line can be reassigned.
  const known = new Set(options.map((option) => option.id));
  const accountNames = new Map(accounts.map((account) => [account.id, account.name]));
  const usedIds = [
    ...lines.map((line) => line.accountId),
    ...lines.flatMap((line) => [line.purposeAccountId, line.split?.shareAccountId].filter((id): id is string => Boolean(id))),
  ];
  const unavailable = [...new Set(usedIds)]
    .filter((accountId) => !known.has(accountId))
    .map((accountId) => ({ id: accountId, label: `${accountNames.get(accountId) ?? "Unbekanntes Konto"} (nicht mehr bebuchbar)` }));

  return (
    <main className="flex-1 bg-slate-50 px-6 py-10 text-slate-900">
      <div className="mx-auto w-full">
        {settlement
          ? <Link href={`/projects/${settlement.project.id}`} className="text-sm text-emerald-700 hover:underline">← Auswertung {settlement.project.name}</Link>
          : <Link href="/journal" className="text-sm text-emerald-700 hover:underline">← Buchungssätze</Link>}
        <section className="mt-4 rounded-xl border border-slate-200 bg-white p-6 shadow-sm">
          <h1 className="text-2xl font-semibold">Neuer Buchungssatz</h1>
          {settlement
            ? <p className="mt-1 text-sm text-slate-600">
              Abrechnung des Projekts {settlement.project.label}: je Partner werden alle Forderungen, Anzahlungen und Verbindlichkeiten des Projekts
              auf 0 gestellt und der Saldo auf eine Forderung oder Verbindlichkeit gebucht. Gespeichert wird erst beim Buchen.
            </p>
            : source && <p className="mt-1 text-sm text-slate-600">Vorausgefüllt aus Buchungssatz Nr. {source.number}. Gespeichert wird erst beim Buchen.</p>}
          {typeof settle === "string" && settle && !settlement && <p role="status" className="mt-1 text-sm text-amber-700">Das Projekt zum Abrechnen wurde nicht gefunden.</p>}
          {settlement && !lines.length && <p role="status" className="mt-1 text-sm text-amber-700">In diesem Projekt ist nichts mehr zu verrechnen.</p>}
          {typeof from === "string" && from && !source && <p role="status" className="mt-1 text-sm text-amber-700">Der Buchungssatz zum Kopieren wurde nicht gefunden.</p>}
          <JournalEditor
            journalId={null}
            date={source && !settlement ? isoDay(source.date) : new Date().toISOString().slice(0, 10)}
            currency="EUR"
            description={settlement?.draft.description ?? source?.description ?? null}
            descriptionPlaceholder="z. B. Verpflegungspauschale Dienstreise"
            transactionLine={null}
            paymentDay={null}
            accrualAccounts={{}}
            accrualSuggestions={accrualSuggestions(accounts, options)}
            shareSuggestions={splitShareSuggestions(accounts, options)}
            projectParticipants={participants}
            lines={lines}
            partners={partners}
            projects={projectOptions(projects)}
            defaultPartnerId={null}
            options={options}
            unavailable={unavailable}
            backHref={settlement ? `/projects/${settlement.project.id}` : "/journal"}
          />
        </section>
      </div>
    </main>
  );
}
