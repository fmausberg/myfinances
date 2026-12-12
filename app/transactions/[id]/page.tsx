import type { Metadata } from "next";
import type { ReactNode } from "react";
import Link from "next/link";
import { notFound } from "next/navigation";
import { requireSession } from "@/lib/session";
import { prisma } from "@/lib/prisma";
import { checkpointRange } from "@/lib/balance-service";
import { hasTimeOfDay } from "@/lib/csv-import";
import { transactionsHref } from "@/lib/bucket-param";
import { isJournalBalanced } from "@/lib/journal";
import { BookButton } from "../book-button";
import { EditCheckpoint } from "../checkpoint-form";
import { EditTransaction } from "../transaction-form";
import { PartnerAssignment } from "../partner-assignment";
import { MergeTransaction } from "../merge-transaction";
import { findMergeCandidates, type ManualSnapshot } from "@/lib/transaction-merge";

export async function generateMetadata({ params }: PageProps<"/transactions/[id]">): Promise<Metadata> {
  const { user } = await requireSession();
  const { id } = await params;
  const transaction = await prisma.transaction.findFirst({ where: { id, bucket: { ownerId: user.id } }, select: { number: true, bucket: { select: { name: true } } } });
  return { title: `${transaction ? `Transaktion #${transaction.number} · ${transaction.bucket.name}` : "Transaktion"} | My Finances` };
}

const day = new Intl.DateTimeFormat("de-DE", { dateStyle: "long", timeZone: "UTC" });
const dateTime = new Intl.DateTimeFormat("de-DE", { dateStyle: "medium", timeStyle: "short" });
const dayTime = new Intl.DateTimeFormat("de-DE", { dateStyle: "long", timeStyle: "short", timeZone: "UTC" });
/** Imported bookings may carry the bank's time of day; others are UTC midnight. */
const bookingDate = (date: Date) => (hasTimeOfDay(date) ? dayTime : day).format(date);
const SOURCES = { MANUAL: "Manuell", FILE_IMPORT: "CSV-Import", API_IMPORT: "API-Import", BALANCE_ADJUSTMENT: "Saldoabgleich (automatisch)" };

export default async function TransactionPage({ params }: PageProps<"/transactions/[id]">) {
  const { user } = await requireSession();
  const { id } = await params;
  const [transaction, buckets, partners] = await Promise.all([
    prisma.transaction.findFirst({
      where: { id, bucket: { ownerId: user.id } },
      select: {
        number: true, amount: true, occurredAt: true, valueDate: true, description: true,
        counterpartyName: true, reference: true, source: true, externalId: true, importData: true,
        createdAt: true, updatedAt: true, bucketId: true, counterpartyId: true, mergedAt: true, manualData: true,
        bucket: { select: { name: true, currency: true } },
        counterparty: { select: { name: true } },
        import: { select: { id: true, fileName: true } },
        balanceCheckpoint: { select: { id: true, date: true, balance: true, note: true } },
        journal: { select: { id: true, lines: { select: { amount: true, isTransactionLine: true } } } },
      },
    }),
    prisma.bucket.findMany({ where: { ownerId: user.id }, select: { id: true, number: true, name: true } }),
    prisma.partner.findMany({ where: { ownerId: user.id }, orderBy: { name: "asc" }, select: { id: true, name: true, type: true } }),
  ]);
  if (!transaction) notFound();

  const bucket = buckets.find((item) => item.id === transaction.bucketId);
  const backHref = bucket ? transactionsHref(bucket, buckets) : "/transactions";
  const amount = transaction.amount.toNumber();
  const money = new Intl.NumberFormat("de-DE", { style: "currency", currency: transaction.bucket.currency });
  const bankId = transaction.externalId?.startsWith("fp:") ? null : transaction.externalId;
  const checkpoint = transaction.balanceCheckpoint;
  const derivation = checkpoint ? await explainCheckpoint(transaction.bucketId, checkpoint) : null;
  const title = derivation ? (derivation.previous ? "Saldodifferenz" : "Anfangsbestand")
    : transaction.counterpartyName ?? transaction.counterparty?.name ?? "Ohne Partner";
  const mergeable = !transaction.mergedAt && transaction.source !== "BALANCE_ADJUSTMENT";
  const mergeOptions = mergeable ? (await findMergeCandidates(user.id, id)).map((item) => ({
    id: item.id, number: item.number, occurredAt: item.occurredAt.toISOString(), amount: item.amount.toFixed(2),
    label: [item.counterpartyName, item.description].filter(Boolean).join(" · ").slice(0, 120) || "ohne Beschreibung",
    journal: item.journal ? { balanced: isJournalBalanced(item.journal.lines) } : null,
    sameAmount: item.sameAmount,
  })) : [];
  const before = transaction.manualData as ManualSnapshot | null;
  const importData = transaction.importData && typeof transaction.importData === "object" && !Array.isArray(transaction.importData)
    ? Object.entries(transaction.importData).map(([key, value]) => [key, String(value ?? "")] as const)
    : [];

  return (
    <main className="flex-1 bg-slate-50 px-6 py-10 text-slate-900">
      <div className="mx-auto max-w-7xl">
        <Link href={backHref} className="text-sm text-emerald-700 hover:underline">← Transaktionen in {transaction.bucket.name}</Link>
        <section className="mt-4 rounded-xl border border-slate-200 bg-white p-6 shadow-sm">
          <p className="text-sm text-slate-500">Transaktion Nr. {transaction.number} · {day.format(transaction.occurredAt)}</p>
          <h1 className="mt-1 break-words text-2xl font-semibold">{title}</h1>
          <p className={`mt-3 text-4xl font-semibold tabular-nums ${amount < 0 ? "text-red-700" : "text-emerald-700"}`}>{money.format(amount)}</p>
          {transaction.description && <p className="mt-4 whitespace-pre-wrap break-words text-slate-700">{transaction.description}</p>}
          {(amount !== 0 || transaction.journal || !checkpoint) && <div className="mt-5 flex flex-wrap items-center gap-x-8 gap-y-3 border-t border-slate-100 pt-4">
            {(amount !== 0 || transaction.journal) && <div className="flex flex-wrap items-center gap-3">
              <span className="text-sm text-slate-600">Buchungssatz:</span>
              <BookButton transactionId={id} size="large"
                journal={transaction.journal ? { id: transaction.journal.id, balanced: isJournalBalanced(transaction.journal.lines) } : null} />
            </div>}
            {!checkpoint && <PartnerAssignment key={transaction.counterpartyId ?? "none"} transactionId={id} partnerId={transaction.counterpartyId} partners={partners} />}
          </div>}
        </section>

        {checkpoint && derivation && <Collapsible title={`Saldo vom ${day.format(checkpoint.date)}`} open>
          <p className="text-sm text-slate-600">Diese Buchung wird automatisch aus dem Saldo berechnet und bei jeder Änderung an den Buchungen dieses Buckets neu ermittelt. {derivation.previous
            ? "Sie gleicht die Differenz zwischen dem erwarteten und dem angegebenen Kontostand aus."
            : "Als erster Saldo des Buckets ergibt sie den Anfangsbestand, datiert auf den Tag vor der frühesten Buchung."}</p>
          <table className="mt-4 w-full max-w-xl text-sm tabular-nums">
            <tbody>
              <tr><th scope="row" className="py-1 pr-6 text-left font-normal">Angegebener Saldo (Tagesende {day.format(checkpoint.date)})</th><td className="py-1 text-right font-medium">{money.format(checkpoint.balance.toNumber())}</td></tr>
              {derivation.previous && <tr><th scope="row" className="py-1 pr-6 text-left font-normal">− Vorheriger Saldo ({day.format(derivation.previous.date)})</th><td className="py-1 text-right">{money.format(derivation.previous.balance)}</td></tr>}
              <tr><th scope="row" className="py-1 pr-6 text-left font-normal">− {derivation.count} {derivation.count === 1 ? "Buchung" : "Buchungen"} {derivation.previous ? "dazwischen" : "bis zum Stichtag"}</th><td className="py-1 text-right">{money.format(derivation.regular)}</td></tr>
              <tr className="border-t border-slate-300"><th scope="row" className="py-1.5 pr-6 text-left font-semibold">= {derivation.previous ? "Differenz" : "Anfangsbestand"}</th><td className={`py-1.5 text-right font-semibold ${amount < 0 ? "text-red-700" : amount > 0 ? "text-emerald-700" : ""}`}>{money.format(amount)}</td></tr>
            </tbody>
          </table>
          <h3 className="mt-6 text-sm font-semibold">Saldo bearbeiten</h3>
          <div className="mt-3">
            <EditCheckpoint
              key={`${checkpoint.date.toISOString()}-${checkpoint.balance.toFixed(2)}-${checkpoint.note ?? ""}`}
              checkpoint={{ id: checkpoint.id, date: checkpoint.date.toISOString().slice(0, 10), balance: checkpoint.balance.toFixed(2), note: checkpoint.note }}
              currency={transaction.bucket.currency}
              backHref={backHref}
            />
          </div>
        </Collapsible>}

        {transaction.source === "MANUAL" && <Collapsible title="Buchung bearbeiten">
          <EditTransaction
            key={`${transaction.updatedAt.toISOString()}`}
            transaction={{
              id, date: transaction.occurredAt.toISOString().slice(0, 10), amount: transaction.amount.toFixed(2),
              counterpartyName: transaction.counterpartyName, counterpartyId: transaction.counterpartyId,
              description: transaction.description, reference: transaction.reference,
            }}
            currency={transaction.bucket.currency}
            partners={partners}
            backHref={backHref}
          />
        </Collapsible>}

        {mergeable && <Collapsible title={transaction.source === "MANUAL" ? "Mit Bankbuchung abgleichen" : "Mit manueller Buchung zusammenführen"}
          open={mergeOptions.some((item) => item.sameAmount)}>
          <MergeTransaction
            transactionId={id}
            manual={transaction.source === "MANUAL"}
            ownJournal={transaction.journal ? { balanced: isJournalBalanced(transaction.journal.lines) } : null}
            options={mergeOptions}
            currency={transaction.bucket.currency}
          />
        </Collapsible>}

        {transaction.mergedAt && before && <Collapsible title="Abgleich">
          <p className="text-sm text-slate-600">
            Manuell erfasst und am {dateTime.format(transaction.mergedAt)} mit der Bankbuchung abgeglichen. Betrag, Datum und Bankdaten stammen aus dem Import.
            Wird der Import rückgängig gemacht, wird sie wieder zur manuellen Buchung mit diesen Werten:
          </p>
          <dl className="mt-4 grid gap-x-8 gap-y-4 text-sm sm:grid-cols-2 lg:grid-cols-4">
            <Detail label="Datum (manuell)">{day.format(new Date(before.occurredAt))}</Detail>
            <Detail label="Betrag (manuell)">{money.format(Number(before.amount))}</Detail>
            <Detail label="Partnername (manuell)">{before.counterpartyName ?? "—"}</Detail>
            <Detail label="Referenz (manuell)">{before.reference ?? "—"}</Detail>
          </dl>
        </Collapsible>}

        <Collapsible title="Details" open>
          <dl className="grid gap-x-8 gap-y-4 text-sm sm:grid-cols-2 lg:grid-cols-3 xl:grid-cols-4">
            <Detail label="Bucket"><Link href={backHref} className="text-emerald-700 hover:underline">{transaction.bucket.name}</Link></Detail>
            <Detail label="Betrag">{money.format(amount)}</Detail>
            <Detail label="Buchungsdatum">{bookingDate(transaction.occurredAt)}</Detail>
            <Detail label="Valutadatum">{transaction.valueDate ? bookingDate(transaction.valueDate) : "—"}</Detail>
            <Detail label="Partnername">{transaction.counterpartyName ?? "—"}</Detail>
            <Detail label="Zugeordneter Partner">{transaction.counterparty?.name ?? "—"}</Detail>
            <Detail label="Referenz">{transaction.reference ?? "—"}</Detail>
            <Detail label="Transaktions-ID der Bank">{bankId ?? "—"}</Detail>
            <Detail label="Quelle">
              {SOURCES[transaction.source]}{transaction.mergedAt && " · abgeglichen mit manueller Buchung"}
              {transaction.import && <> · <Link href={`/imports/${transaction.import.id}`} className="text-emerald-700 hover:underline">{transaction.import.fileName}</Link></>}
            </Detail>
            <Detail label="Erfasst am">{dateTime.format(transaction.createdAt)}</Detail>
            <div className="sm:col-span-2 lg:col-span-3 xl:col-span-4"><Detail label="Verwendungszweck">{transaction.description ?? "—"}</Detail></div>
          </dl>
        </Collapsible>

        {importData.length > 0 && <Collapsible title={`Originaldaten aus dem Import (${importData.length} Spalten)`}>
          <p className="text-sm text-slate-600">Alle Spalten der CSV-Zeile, unverändert aus der Datei übernommen.</p>
          <div className="mt-4 overflow-x-auto">
            <table className="w-full text-sm">
              <thead className="text-left text-xs text-slate-500"><tr><th scope="col" className="w-1/4 py-2 pr-4 font-medium">Spalte</th><th scope="col" className="py-2 font-medium">Wert</th></tr></thead>
              <tbody>{importData.map(([key, value]) => <tr key={key} className="border-t border-slate-100 align-top">
                <th scope="row" className="py-2 pr-4 text-left font-normal text-slate-600">{key}</th>
                <td className="break-all py-2 font-mono text-xs">{value.trim() ? value : <span className="text-slate-400">leer</span>}</td>
              </tr>)}</tbody>
            </table>
          </div>
        </Collapsible>}
      </div>
    </main>
  );
}

function Detail({ label, children }: { label: string; children: ReactNode }) {
  return <div><dt className="text-slate-500">{label}</dt><dd className="mt-0.5 whitespace-pre-wrap break-words font-medium">{children}</dd></div>;
}

function Collapsible({ title, open, children }: { title: string; open?: boolean; children: ReactNode }) {
  return (
    <details open={open} className="group mt-6 rounded-xl border border-slate-200 bg-white shadow-sm">
      <summary className="flex cursor-pointer list-none items-center justify-between gap-4 rounded-xl px-6 py-4 hover:bg-slate-50 focus-visible:outline-2 focus-visible:outline-emerald-700 [&::-webkit-details-marker]:hidden">
        <h2 className="text-lg font-semibold">{title}</h2>
        <svg aria-hidden="true" width="18" height="18" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.8" strokeLinecap="round" strokeLinejoin="round" className="shrink-0 text-slate-500 transition-transform group-open:rotate-180"><path d="m6 9 6 6 6-6" /></svg>
      </summary>
      <div className="border-t border-slate-100 px-6 pb-6 pt-4">{children}</div>
    </details>
  );
}

/** The numbers behind an adjustment, mirroring recalculateBalances in lib/balance-service.ts. */
async function explainCheckpoint(bucketId: string, checkpoint: { date: Date }) {
  const previous = await prisma.balanceCheckpoint.findFirst({
    where: { bucketId, date: { lt: checkpoint.date } },
    orderBy: { date: "desc" },
    select: { date: true, balance: true },
  });
  const { _sum, _count } = await prisma.transaction.aggregate({
    where: { bucketId, source: { not: "BALANCE_ADJUSTMENT" }, occurredAt: checkpointRange(previous?.date, checkpoint.date) },
    _sum: { amount: true },
    _count: true,
  });
  return {
    previous: previous ? { date: previous.date, balance: previous.balance.toNumber() } : null,
    regular: _sum.amount?.toNumber() ?? 0,
    count: _count,
  };
}
