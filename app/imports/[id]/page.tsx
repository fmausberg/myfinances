import type { Metadata } from "next";
import type { ReactNode } from "react";
import Link from "next/link";
import { notFound } from "next/navigation";
import { requireSession } from "@/lib/session";
import { prisma } from "@/lib/prisma";
import {
  detectDelimiter, detectHeaderRow, parseCsv, suggestMapping, validateMapping,
  type CsvMapping, type ImportIssue,
} from "@/lib/csv-import";
import type { StoredMapping } from "@/lib/transaction-import-service";
import { ImportWizard } from "./import-wizard";
import { DeleteImportButton } from "./delete-import-button";

export async function generateMetadata({ params }: PageProps<"/imports/[id]">): Promise<Metadata> {
  const { user } = await requireSession();
  const { id } = await params;
  const row = await prisma.transactionImport.findFirst({ where: { id, ownerId: user.id }, select: { number: true, fileName: true } });
  return { title: `${row ? `Import #${row.number} · ${row.fileName}` : "CSV-Import"} | My Finances` };
}

const PREVIEW_LINES = 80;
const day = new Intl.DateTimeFormat("de-DE", { dateStyle: "medium", timeZone: "UTC" });

/** Reuses the bucket's last mapping when the new file has the identical header row. */
async function initialMapping(ownerId: string, bucketId: string, preview: string): Promise<CsvMapping> {
  const previous = await prisma.transactionImport.findFirst({
    where: { ownerId, bucketId, status: "COMPLETED" },
    orderBy: { completedAt: "desc" },
    select: { mapping: true },
  });
  const stored = previous?.mapping as StoredMapping | null | undefined;
  if (stored && Array.isArray(stored.headers)) {
    const mapping = validateMapping(stored, stored.headers.length);
    const headers = typeof mapping === "string" ? null : parseCsv(preview, mapping.delimiter)[mapping.headerRow];
    if (typeof mapping !== "string" && headers && JSON.stringify(headers) === JSON.stringify(stored.headers)) return mapping;
  }
  const delimiter = detectDelimiter(preview);
  const rows = parseCsv(preview, delimiter);
  return suggestMapping(rows, detectHeaderRow(rows), delimiter);
}

export default async function ImportPage({ params }: PageProps<"/imports/[id]">) {
  const { user } = await requireSession();
  const { id } = await params;
  const record = await prisma.transactionImport.findFirst({
    where: { id, ownerId: user.id, bucket: { ownerId: user.id } },
    select: {
      id: true, fileName: true, fileSize: true, encoding: true, status: true, content: true, bucketId: true,
      importedCount: true, duplicateCount: true, errorCount: true, issues: true, completedAt: true,
      bucket: { select: { name: true, currency: true } },
    },
  });
  if (!record) notFound();
  const currency = new Intl.NumberFormat("de-DE", { style: "currency", currency: record.bucket.currency });

  let body: ReactNode;
  if (record.status === "PENDING") {
    const lines = record.content.split(/\r\n|\n|\r/);
    const preview = lines.slice(0, PREVIEW_LINES).join("\n");
    body = <ImportWizard
      importId={record.id}
      preview={preview}
      lineCount={lines.length}
      currency={record.bucket.currency}
      initialMapping={await initialMapping(user.id, record.bucketId, preview)}
    />;
  } else {
    const issues = (record.issues ?? []) as ImportIssue[];
    const errors = issues.filter((issue) => issue.kind === "error");
    const duplicates = issues.filter((issue) => issue.kind === "duplicate");
    const transactions = await prisma.transaction.findMany({
      where: { importId: record.id, bucketId: record.bucketId },
      orderBy: [{ occurredAt: "asc" }, { number: "asc" }],
      take: 200,
      select: { id: true, occurredAt: true, amount: true, counterpartyName: true, description: true, mergedAt: true },
    });
    const mergedCount = await prisma.transaction.count({ where: { importId: record.id, bucketId: record.bucketId, mergedAt: { not: null } } });
    body = <>
      <dl className="mt-8 grid gap-4 sm:grid-cols-2 lg:grid-cols-4">
        {[
          ["Importiert", record.importedCount, "text-emerald-700"],
          ["Mit manuellen Buchungen abgeglichen", mergedCount, "text-sky-700"],
          ["Duplikate übersprungen", record.duplicateCount, "text-slate-700"],
          ["Fehlerhafte Zeilen", record.errorCount, record.errorCount ? "text-red-700" : "text-slate-700"],
        ].map(([label, value, color]) => <div key={label as string} className="rounded-xl border border-slate-200 bg-white p-5 shadow-sm">
          <dt className="text-sm text-slate-500">{label}</dt><dd className={`mt-1 text-3xl font-semibold ${color}`}>{value}</dd>
        </div>)}
      </dl>
      {errors.length > 0 && <section className="mt-10">
        <h2 className="text-lg font-semibold text-red-800">Nicht importierte Zeilen ({errors.length})</h2>
        <p className="mt-1 text-sm text-slate-600">Diese Zeilen konnten nicht gelesen werden. Korrigiere sie bei Bedarf in der Datei und lade nur sie erneut hoch – bereits importierte Zeilen werden dabei als Duplikat erkannt.</p>
        <IssueTable issues={errors} />
      </section>}
      {duplicates.length > 0 && <details className="mt-8">
        <summary className="cursor-pointer text-lg font-semibold">Übersprungene Duplikate ({duplicates.length})</summary>
        <IssueTable issues={duplicates} />
      </details>}
      <section className="mt-10">
        <h2 className="text-lg font-semibold">Importierte und abgeglichene Buchungen{record.importedCount + mergedCount > transactions.length ? ` (erste ${transactions.length} von ${record.importedCount + mergedCount})` : ""}</h2>
        {transactions.length === 0 ? <p className="mt-2 text-sm text-slate-600">Keine neuen Buchungen.</p> :
          <div role="region" aria-label="Importierte Buchungen" tabIndex={0} className="mt-4 overflow-x-auto rounded-xl border border-slate-200 bg-white shadow-sm">
            <table className="w-full text-sm">
              <thead className="bg-slate-50 text-left text-xs text-slate-500"><tr>{["Datum", "Betrag", "Partner", "Verwendungszweck"].map((label) => <th scope="col" key={label} className="px-4 py-3 font-medium">{label}</th>)}</tr></thead>
              <tbody>{transactions.map((item) => <tr key={item.id} className="border-t border-slate-100 align-top">
                <td className="whitespace-nowrap px-4 py-2">{day.format(item.occurredAt)}</td>
                <td className={`whitespace-nowrap px-4 py-2 text-right tabular-nums ${item.amount.isNegative() ? "text-red-700" : "text-emerald-700"}`}>{currency.format(item.amount.toNumber())}</td>
                <td className="px-4 py-2"><Link href={`/transactions/${item.id}`} className="hover:underline">{item.counterpartyName ?? "—"}</Link>{item.mergedAt && <span className="ml-2 rounded bg-sky-50 px-1.5 py-0.5 text-xs text-sky-800">abgeglichen</span>}</td>
                <td className="max-w-md px-4 py-2 text-slate-600">{item.description ?? "—"}</td>
              </tr>)}</tbody>
            </table>
          </div>}
      </section>
    </>;
  }

  return (
    <main className="flex-1 bg-slate-50 px-6 py-10 text-slate-900">
      <div className="mx-auto max-w-6xl">
        <div className="flex flex-wrap items-start justify-between gap-4">
          <div>
            <Link href="/imports" className="text-sm text-emerald-700 hover:underline">← Alle Importe</Link>
            <h1 className="mt-2 break-all text-3xl font-semibold">{record.fileName}</h1>
            <p className="mt-2 text-slate-600">
              Bucket <strong>{record.bucket.name}</strong> · {(record.fileSize / 1024).toFixed(1)} KB · {record.encoding}
              {record.completedAt && <> · importiert am {day.format(record.completedAt)}</>}
            </p>
          </div>
          <DeleteImportButton importId={record.id} importedCount={record.status === "COMPLETED" ? record.importedCount : null}
            mergedCount={record.status === "COMPLETED" ? await prisma.transaction.count({ where: { importId: record.id, mergedAt: { not: null } } }) : 0} />
        </div>
        {body}
      </div>
    </main>
  );
}

function IssueTable({ issues }: { issues: ImportIssue[] }) {
  return (
    <div role="region" aria-label="Zeilen" tabIndex={0} className="mt-4 overflow-x-auto rounded-xl border border-slate-200 bg-white shadow-sm">
      <table className="w-full text-sm">
        <thead className="bg-slate-50 text-left text-xs text-slate-500"><tr>{["Zeile", "Grund", "Inhalt der Zeile"].map((label) => <th scope="col" key={label} className="px-4 py-3 font-medium">{label}</th>)}</tr></thead>
        <tbody>{issues.map((issue) => <tr key={issue.line} className="border-t border-slate-100 align-top">
          <td className="px-4 py-2 tabular-nums">{issue.line}</td>
          <td className="px-4 py-2">{issue.message}</td>
          <td className="max-w-xl px-4 py-2 font-mono text-xs text-slate-500"><span className="line-clamp-2 break-all" title={issue.values.join(" | ")}>{issue.values.join(" | ")}</span></td>
        </tr>)}</tbody>
      </table>
    </div>
  );
}
