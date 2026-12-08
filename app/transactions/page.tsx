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

export const metadata: Metadata = { title: "Transaktionen | My Finances" };

const PAGE_SIZE = 100;

export default async function TransactionsPage({ searchParams }: PageProps<"/transactions">) {
  const { user } = await requireSession();
  const { bucket: rawBucket, page: rawPage } = await searchParams;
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
  const page = Math.max(1, Number.parseInt(typeof rawPage === "string" ? rawPage : "1", 10) || 1);

  // Ownership is enforced through the bucket relation on every query.
  const where = { bucketId: selected.id, bucket: { ownerId: user.id } };
  // Newest first. Within a day the end-of-day balance adjustment comes first
  // (BALANCE_ADJUSTMENT is the last enum value), matching the running balance.
  const orderBy = [{ occurredAt: "desc" }, { source: "desc" }, { number: "desc" }] as const;
  const [total, sum, newerOnPreviousPages, firstCheckpoint, transactions, partners] = await Promise.all([
    prisma.transaction.count({ where }),
    prisma.transaction.aggregate({ where, _sum: { amount: true } }),
    page > 1 ? prisma.transaction.aggregate({ where, orderBy: [...orderBy], take: (page - 1) * PAGE_SIZE, _sum: { amount: true } }) : null,
    prisma.balanceCheckpoint.findFirst({ where: { bucketId: selected.id }, orderBy: { date: "asc" }, select: { id: true } }),
    prisma.transaction.findMany({
      where,
      orderBy: [...orderBy],
      skip: (page - 1) * PAGE_SIZE,
      take: PAGE_SIZE,
      select: {
        id: true, amount: true, occurredAt: true, description: true, counterpartyName: true, source: true,
        balanceCheckpoint: { select: { id: true, balance: true, note: true } },
        journal: { select: { id: true, lines: { select: { amount: true, isTransactionLine: true } } } },
      },
    }),
    prisma.partner.findMany({ where: { ownerId: user.id }, orderBy: { name: "asc" }, select: { name: true } }),
  ]);
  const currentBalance = sum._sum.amount?.toNumber() ?? 0;
  // Running balance after each row = current balance minus everything newer.
  let balanceAfter = currentBalance - (newerOnPreviousPages?._sum.amount?.toNumber() ?? 0);
  const rows: TransactionRow[] = transactions.map((item) => {
    const row: TransactionRow = {
      id: item.id, amount: item.amount.toFixed(2), occurredAt: item.occurredAt.toISOString(),
      description: item.description, counterpartyName: item.counterpartyName,
      manual: item.source === "MANUAL",
      balanceAfter: balanceAfter.toFixed(2),
      checkpoint: item.balanceCheckpoint ? {
        balance: item.balanceCheckpoint.balance.toFixed(2), note: item.balanceCheckpoint.note,
        opening: item.balanceCheckpoint.id === firstCheckpoint?.id,
      } : null,
      journal: item.journal ? { id: item.journal.id, balanced: isJournalBalanced(item.journal.lines) } : null,
    };
    balanceAfter -= item.amount.toNumber();
    return row;
  });
  const pages = Math.max(1, Math.ceil(total / PAGE_SIZE));
  const pageHref = (target: number) => {
    const query = new URLSearchParams({ bucket: bucketParam(selected, buckets) });
    if (target > 1) query.set("page", String(target));
    return `/transactions?${query}`;
  };

  return (
    <main className="flex-1 bg-slate-50 px-6 py-10 text-slate-900">
      <div className="mx-auto max-w-6xl">
        <div className="flex flex-wrap items-end justify-between gap-4">
          <div className="mr-auto">
            <h1 className="text-3xl font-semibold">Transaktionen</h1>
            <p className="mt-2 text-slate-600">
              {total} {total === 1 ? "Buchung" : "Buchungen"} in <strong>{selected.name}</strong>
              {" · "}Kontostand <strong className="tabular-nums">{new Intl.NumberFormat("de-DE", { style: "currency", currency: selected.currency }).format(currentBalance)}</strong>
            </p>
          </div>
          <BucketFilter options={bucketOptions(buckets)} value={bucketParam(selected, buckets)} />
          <NewTransaction key={"t-" + selected.id} bucketId={selected.id} currency={selected.currency}
            partners={[...new Set(partners.map((partner) => partner.name))]} disabled={selected.bookingAccount.isArchived} />
          <NewCheckpoint key={selected.id} bucketId={selected.id} currency={selected.currency} />
        </div>
        {rows.length === 0
          ? <section className="mt-8 rounded-xl border border-dashed border-slate-300 p-10 text-center">
            <h2 className="font-semibold">Keine Transaktionen</h2>
            <p className="mt-2 text-sm text-slate-600">Erfasse eine Buchung, importiere Umsätze über den <Link href="/imports" className="font-medium text-emerald-700 underline">CSV-Import</Link> oder erfasse einen Saldo.</p>
          </section>
          : <TransactionTable rows={rows} currency={selected.currency} />}
        {pages > 1 && <nav aria-label="Seiten" className="mt-6 flex items-center justify-between text-sm">
          {page > 1 ? <Link href={pageHref(page - 1)} className="font-medium text-emerald-700 hover:underline">← Neuere</Link> : <span />}
          <span className="text-slate-500">Seite {page} von {pages}</span>
          {page < pages ? <Link href={pageHref(page + 1)} className="font-medium text-emerald-700 hover:underline">Ältere →</Link> : <span />}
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
