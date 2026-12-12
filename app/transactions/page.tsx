import type { Metadata } from "next";
import Link from "next/link";
import { redirect } from "next/navigation";
import { requireSession } from "@/lib/session";
import { prisma } from "@/lib/prisma";
import { bucketParam, resolveBucketParam } from "@/lib/bucket-param";
import { isJournalBalanced } from "@/lib/journal";
import { BucketFilter } from "./bucket-filter";
import { TransactionTable, type TransactionRow } from "./transaction-table";
import { NewCheckpoint } from "./checkpoint-form";
import { NewTransaction } from "./transaction-form";
import { PageSizeSelect, TransactionFilterRow } from "./transaction-filters";
import { EMPTY_FILTERS, hasActiveFilters, readPageSize, readTransactionFilters, transactionsHref } from "@/lib/transaction-filters";
import { pageTransactions, summarizeTransactions } from "@/lib/transaction-list";

export async function generateMetadata({ searchParams }: PageProps<"/transactions">): Promise<Metadata> {
  const { user } = await requireSession();
  const { bucket: raw } = await searchParams;
  const buckets = typeof raw === "string" && raw
    ? await prisma.bucket.findMany({ where: { ownerId: user.id }, select: { id: true, number: true, name: true } })
    : [];
  const bucket = typeof raw === "string" && raw ? resolveBucketParam(raw, buckets) : null;
  return { title: `Transaktionen${bucket ? ` · ${bucket.name}` : ""} | My Finances` };
}

export default async function TransactionsPage({ searchParams }: PageProps<"/transactions">) {
  const { user } = await requireSession();
  const params = await searchParams;
  const { bucket: rawBucket, page: rawPage } = params;
  const buckets = await prisma.bucket.findMany({
    where: { ownerId: user.id, bookingAccount: { ownerId: user.id } },
    orderBy: [{ position: "asc" }, { number: "asc" }],
    select: { id: true, number: true, name: true, currency: true, bookingAccount: { select: { isArchived: true } } },
  });
  if (buckets.length === 0) {
    return <main className="flex-1 bg-slate-50 px-6 py-10 text-slate-900"><div className="mx-auto max-w-6xl">
      <h1 className="text-3xl font-semibold">Transaktionen</h1>
      <p role="status" className="mt-8 rounded-xl border border-dashed border-slate-300 p-10 text-center text-sm text-slate-600">Du hast noch keinen Bucket. <Link href="/buckets" className="font-medium text-emerald-700 underline">Bucket anlegen</Link></p>
    </div></main>;
  }
  const param = typeof rawBucket === "string" && rawBucket ? rawBucket : null;
  // Transactions are always shown for exactly one bucket; default to the first one.
  if (!param) redirect(`/transactions?${new URLSearchParams({ bucket: bucketParam(buckets[0], buckets) })}`);
  const selected = resolveBucketParam(param, buckets);
  if (!selected) {
    return <main className="flex-1 bg-slate-50 px-6 py-10 text-slate-900"><div className="mx-auto max-w-6xl">
      <div className="flex flex-wrap items-end justify-between gap-4">
        <h1 className="text-3xl font-semibold">Transaktionen</h1>
        <BucketFilter options={bucketOptions(buckets)} value="" />
      </div>
      <p role="alert" className="mt-5 rounded-lg bg-amber-50 p-3 text-sm text-amber-800">Bucket „{param}“ wurde nicht gefunden. Bitte wähle einen Bucket aus.</p>
    </div></main>;
  }
  const filters = readTransactionFilters(params);
  const filtered = hasActiveFilters(filters);
  const size = readPageSize(params.size);
  const bucket = bucketParam(selected, buckets);

  // Ownership is enforced through the bucket relation on every query.
  const where = { bucketId: selected.id, bucket: { ownerId: user.id } };
  const [total, sum, matches, firstCheckpoint, partners, imported] = await Promise.all([
    prisma.transaction.count({ where }),
    prisma.transaction.aggregate({ where, _sum: { amount: true } }),
    filtered ? summarizeTransactions(user.id, selected.id, filters) : null,
    prisma.balanceCheckpoint.findFirst({ where: { bucketId: selected.id }, orderBy: { date: "asc" }, select: { id: true } }),
    prisma.partner.findMany({ where: { ownerId: user.id }, orderBy: { name: "asc" }, select: { id: true, name: true, type: true } }),
    // Only in buckets fed by imports a manual booking is still waiting for its bank row.
    prisma.transaction.findFirst({ where: { bucketId: selected.id, source: { in: ["FILE_IMPORT", "API_IMPORT"] } }, select: { id: true } }),
  ]);
  const currentBalance = sum._sum.amount?.toNumber() ?? 0;
  const count = matches?.count ?? total;
  const pages = Math.max(1, Math.ceil(count / size));
  const page = Math.min(pages, Math.max(1, Number.parseInt(typeof rawPage === "string" ? rawPage : "1", 10) || 1));

  // Ids and running balances come from one SQL query (balance over the whole bucket, then filtered).
  const pageRows = await pageTransactions(user.id, selected.id, filters, page, size);
  const details = new Map((await prisma.transaction.findMany({
    where: { ...where, id: { in: pageRows.map((row) => row.id) } },
    select: {
      id: true, amount: true, occurredAt: true, description: true, counterpartyName: true, source: true,
      balanceCheckpoint: { select: { id: true, balance: true, note: true } },
      journal: { select: { id: true, lines: { select: { amount: true, isTransactionLine: true } } } },
    },
  })).map((item) => [item.id, item]));
  const rows: TransactionRow[] = pageRows.flatMap(({ id, balanceAfter }) => {
    const item = details.get(id);
    if (!item) return [];
    return [{
      id: item.id, amount: item.amount.toFixed(2), occurredAt: item.occurredAt.toISOString(),
      description: item.description, counterpartyName: item.counterpartyName,
      manual: item.source === "MANUAL",
      unconfirmed: item.source === "MANUAL" && !!imported,
      balanceAfter: Number(balanceAfter).toFixed(2),
      checkpoint: item.balanceCheckpoint ? {
        balance: item.balanceCheckpoint.balance.toFixed(2), note: item.balanceCheckpoint.note,
        opening: item.balanceCheckpoint.id === firstCheckpoint?.id,
      } : null,
      journal: item.journal ? { id: item.journal.id, balanced: isJournalBalanced(item.journal.lines) } : null,
    }];
  });
  const money = new Intl.NumberFormat("de-DE", { style: "currency", currency: selected.currency });
  const pageHref = (target: number) => transactionsHref(bucket, filters, size, target);

  return (
    <main className="flex-1 bg-slate-50 px-6 py-10 text-slate-900">
      <div className="w-full">
        <div className="flex flex-wrap items-end justify-between gap-4">
          <div className="mr-auto">
            <h1 className="text-3xl font-semibold">Transaktionen</h1>
            <p className="mt-2 text-slate-600">
              {total} {total === 1 ? "Buchung" : "Buchungen"} in <strong>{selected.name}</strong>
              {" · "}Kontostand <strong className="tabular-nums">{money.format(currentBalance)}</strong>
            </p>
            {matches && <p className="mt-1 text-sm text-slate-600">
              Gefiltert: <strong>{matches.count}</strong> Treffer
              {" · "}Summe <strong className="tabular-nums">{money.format(matches.sum)}</strong>
              {" · "}<Link href={transactionsHref(bucket, EMPTY_FILTERS, size)} className="font-medium text-emerald-700 hover:underline">Filter zurücksetzen</Link>
            </p>}
          </div>
          <BucketFilter options={bucketOptions(buckets)} value={bucket} />
          <NewTransaction key={"t-" + selected.id} bucketId={selected.id} currency={selected.currency}
            partners={partners} disabled={selected.bookingAccount.isArchived} />
          <NewCheckpoint key={selected.id} bucketId={selected.id} currency={selected.currency} />
        </div>
        {total === 0
          ? <section className="mt-8 rounded-xl border border-dashed border-slate-300 p-10 text-center">
            <h2 className="font-semibold">Keine Transaktionen</h2>
            <p className="mt-2 text-sm text-slate-600">Erfasse eine Buchung, importiere Umsätze über den <Link href="/imports" className="font-medium text-emerald-700 underline">CSV-Import</Link> oder erfasse einen Saldo.</p>
          </section>
          : <TransactionTable rows={rows} currency={selected.currency} empty="Keine Buchungen passen zu den Filtern."
            filterRow={<TransactionFilterRow key={selected.id} bucket={bucket} filters={filters} size={size} />} />}
        {total > 0 && <nav aria-label="Seiten" className="mt-6 grid grid-cols-3 items-center text-sm">
          <span>{page > 1 && <Link href={pageHref(page - 1)} className="font-medium text-emerald-700 hover:underline">← Neuere</Link>}</span>
          <span className="flex items-center justify-center gap-4 text-slate-500">
            {pages > 1 && <span>Seite {page} von {pages}</span>}
            <PageSizeSelect bucket={bucket} filters={filters} size={size} />
          </span>
          <span className="text-right">{page < pages && <Link href={pageHref(page + 1)} className="font-medium text-emerald-700 hover:underline">Ältere →</Link>}</span>
        </nav>}
      </div>
    </main>
  );
}

function bucketOptions(buckets: { id: string; number: number; name: string; currency: string; bookingAccount: { isArchived: boolean } }[]) {
  return buckets.map((bucket) => ({
    value: bucketParam(bucket, buckets),
    label: `${bucket.name} (${bucket.currency})${bucket.bookingAccount.isArchived ? " – archiviert" : ""}`,
  }));
}
