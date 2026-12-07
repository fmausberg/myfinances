import type { Metadata } from "next";
import Link from "next/link";
import { requireSession } from "@/lib/session";
import { prisma } from "@/lib/prisma";
import { SignOutButton } from "@/components/sign-out-button";
import { UploadForm } from "./upload-form";

export const metadata: Metadata = { title: "CSV-Import | My Finances" };

const dateTime = new Intl.DateTimeFormat("de-DE", { dateStyle: "medium", timeStyle: "short" });

export default async function ImportsPage({ searchParams }: PageProps<"/imports">) {
  const { user } = await requireSession();
  const { bucket } = await searchParams;
  const [buckets, imports] = await Promise.all([
    prisma.bucket.findMany({
      where: { ownerId: user.id, bookingAccount: { ownerId: user.id, isArchived: false } },
      orderBy: [{ position: "asc" }, { number: "asc" }],
      select: { id: true, name: true, currency: true },
    }),
    prisma.transactionImport.findMany({
      where: { ownerId: user.id },
      orderBy: { createdAt: "desc" },
      take: 100,
      select: {
        id: true, fileName: true, status: true, createdAt: true,
        importedCount: true, duplicateCount: true, errorCount: true,
        bucket: { select: { name: true } },
      },
    }),
  ]);
  const preselected = typeof bucket === "string" && buckets.some((item) => item.id === bucket) ? bucket : "";
  return (
    <main className="flex-1 bg-slate-50 px-6 py-10 text-slate-900">
      <div className="mx-auto max-w-5xl">
        <header className="flex flex-wrap items-center justify-between gap-4">
          <Link href="/" className="text-xl font-bold tracking-tight">My Finances</Link>
          <nav aria-label="Hauptnavigation" className="flex flex-wrap items-center gap-5 text-sm">
            <Link href="/">Mein Konto</Link><Link href="/partners">Partner</Link>
            <Link href="/booking-accounts">Buchungskonten</Link><Link href="/buckets">Buckets</Link>
            <Link href="/imports" aria-current="page" className="font-semibold text-emerald-700">Import</Link>
            <SignOutButton />
          </nav>
        </header>
        <div className="mt-12">
          <h1 className="text-3xl font-semibold">CSV-Import</h1>
          <p className="mt-2 text-slate-600">Lade einen Umsatz-Export deiner Bank hoch, ordne die Spalten zu und übernimm die Buchungen in einen Bucket.</p>
        </div>
        {buckets.length === 0
          ? <p role="status" className="mt-8 rounded-xl border border-dashed border-slate-300 p-8 text-center text-sm text-slate-600">Du brauchst zuerst einen aktiven Bucket. <Link href="/buckets" className="font-medium text-emerald-700 underline">Buckets verwalten</Link></p>
          : <UploadForm buckets={buckets} defaultBucketId={preselected} />}
        <h2 className="mt-12 text-lg font-semibold">Bisherige Importe</h2>
        {imports.length === 0 ? <p className="mt-3 text-sm text-slate-600">Noch keine Importe.</p> :
          <div role="region" aria-label="Bisherige Importe" tabIndex={0} className="mt-4 overflow-x-auto rounded-xl border border-slate-200 bg-white shadow-sm">
            <table className="w-full text-sm">
              <thead className="bg-slate-50 text-left text-xs text-slate-500"><tr>{["Hochgeladen", "Datei", "Bucket", "Status", "Ergebnis"].map((label) => <th scope="col" key={label} className="px-4 py-3 font-medium">{label}</th>)}</tr></thead>
              <tbody>{imports.map((item) => <tr key={item.id} className="border-t border-slate-100 hover:bg-slate-50">
                <td className="whitespace-nowrap px-4 py-3">{dateTime.format(item.createdAt)}</td>
                <th scope="row" className="px-4 py-3 text-left font-medium"><Link href={`/imports/${item.id}`} className="text-emerald-700 hover:underline">{item.fileName}</Link></th>
                <td className="px-4 py-3">{item.bucket.name}</td>
                <td className="px-4 py-3">{item.status === "COMPLETED" ? "Importiert" : <span className="font-medium text-amber-700">Zuordnung offen</span>}</td>
                <td className="whitespace-nowrap px-4 py-3 text-slate-600">{item.status === "COMPLETED" ? `${item.importedCount} neu · ${item.duplicateCount} Duplikate · ${item.errorCount} Fehler` : "—"}</td>
              </tr>)}</tbody>
            </table>
          </div>}
      </div>
    </main>
  );
}
