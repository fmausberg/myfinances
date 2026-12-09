import "dotenv/config";
import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { test } from "node:test";
import { prisma } from "../lib/prisma";
import { pageTransactions, summarizeTransactions } from "../lib/transaction-list";
import { EMPTY_FILTERS, readTransactionFilters, transactionsHref, type TransactionFilters } from "../lib/transaction-filters";

const date = (day: number) => new Date(Date.UTC(2026, 10, day));

test("Transaction list filters", async (t) => {
  const suffix = randomUUID();
  const owner = await prisma.user.create({ data: { name: "List test", email: `list-${suffix}@example.com` } });
  const stranger = await prisma.user.create({ data: { name: "Other", email: `list-other-${suffix}@example.com` } });
  try {
    const account = await prisma.bookingAccount.create({ data: { name: "Giro", ownerId: owner.id, type: "LIQUID_ASSETS" } });
    const bucket = await prisma.bucket.create({ data: { name: "Giro", ownerId: owner.id, bookingAccountId: account.id } });
    const counter = await prisma.bookingAccount.create({ data: { name: "Lebensmittel", ownerId: owner.id, type: "EXPENSES" } });
    const add = (day: number, amount: string, counterpartyName: string | null, description: string | null) =>
      prisma.transaction.create({ data: { bucketId: bucket.id, occurredAt: date(day), amount, counterpartyName, description, source: "FILE_IMPORT" } });
    const salary = await add(1, "2000.00", "Arbeitgeber GmbH", "Gehalt November");
    const rewe = await add(3, "-45.10", "REWE Markt", "Einkauf 100%_sicher");
    const rent = await add(5, "-800.00", "Vermieter", "Miete");
    const rewe2 = await add(7, "-12.40", "rewe city", "Einkauf");
    // Booked journal for rent, open journal for the first REWE purchase.
    const booked = await prisma.journal.create({ data: { ownerId: owner.id, date: date(5), transactionId: rent.id } });
    await prisma.journalLine.createMany({ data: [
      { journalId: booked.id, bookingAccountId: account.id, amount: "-800.00", isTransactionLine: true },
      { journalId: booked.id, bookingAccountId: counter.id, amount: "800.00" },
    ] });
    const open = await prisma.journal.create({ data: { ownerId: owner.id, date: date(3), transactionId: rewe.id } });
    await prisma.journalLine.create({ data: { journalId: open.id, bookingAccountId: account.id, amount: "-45.10", isTransactionLine: true } });

    const list = (filters: Partial<TransactionFilters>, page = 1, size = 100) =>
      pageTransactions(owner.id, bucket.id, { ...EMPTY_FILTERS, ...filters }, page, size);

    await t.test("orders newest first with the running balance of the whole bucket", async () => {
      const rows = await list({});
      assert.deepEqual(rows.map((row) => row.id), [rewe2.id, rent.id, rewe.id, salary.id]);
      assert.deepEqual(rows.map((row) => Number(row.balanceAfter)), [1142.5, 1154.9, 1954.9, 2000]);
    });

    await t.test("keeps the real balance when filtered and pages correctly", async () => {
      const rows = await list({ partner: "REWE" });
      assert.deepEqual(rows.map((row) => [row.id, Number(row.balanceAfter)]), [[rewe2.id, 1142.5], [rewe.id, 1954.9]]);
      assert.deepEqual(await summarizeTransactions(owner.id, bucket.id, { ...EMPTY_FILTERS, partner: "rewe" }), { count: 2, sum: -57.5 });
      assert.deepEqual((await list({}, 2, 3)).map((row) => row.id), [salary.id]);
    });

    await t.test("filters by text, date, amount and booking status", async () => {
      assert.deepEqual((await list({ q: "100%_" })).map((row) => row.id), [rewe.id]);
      assert.deepEqual((await list({ q: "%" })).map((row) => row.id), [rewe.id]); // wildcard is literal
      assert.deepEqual((await list({ from: "2026-11-03", to: "2026-11-05" })).map((row) => row.id), [rent.id, rewe.id]);
      assert.deepEqual((await list({ min: "-50", max: "-12,40" })).map((row) => row.id), [rewe2.id, rewe.id]);
      assert.deepEqual((await list({ min: "1.000,00" })).map((row) => row.id), [salary.id]);
      assert.deepEqual((await list({ status: ["none"] })).map((row) => row.id), [rewe2.id, salary.id]);
      assert.deepEqual((await list({ status: ["open"] })).map((row) => row.id), [rewe.id]);
      assert.deepEqual((await list({ status: ["booked", "open"] })).map((row) => row.id), [rent.id, rewe.id]);
    });

    await t.test("never returns another owner's bucket", async () => {
      assert.deepEqual(await pageTransactions(stranger.id, bucket.id, EMPTY_FILTERS, 1, 100), []);
    });

    await t.test("round-trips filters through the URL", () => {
      const filters: TransactionFilters = { from: "2026-11-01", to: "", partner: "rewe", q: "", min: "-50", max: "", status: ["none", "open"] };
      const href = transactionsHref("giro", filters, 250, 2);
      const params = Object.fromEntries(new URL(href, "http://x").searchParams);
      assert.deepEqual(readTransactionFilters(params), filters);
      assert.equal(params.size, "250");
      assert.equal(params.page, "2");
      assert.deepEqual(readTransactionFilters({ from: "2026-02-30", status: "x,booked" }), { ...EMPTY_FILTERS, status: ["booked"] });
    });
  } finally {
    await prisma.journal.deleteMany({ where: { ownerId: owner.id } });
    await prisma.transaction.deleteMany({ where: { bucket: { ownerId: owner.id } } });
    await prisma.bucket.deleteMany({ where: { ownerId: owner.id } });
    await prisma.bookingAccount.deleteMany({ where: { ownerId: owner.id } });
    await prisma.user.deleteMany({ where: { id: { in: [owner.id, stranger.id] } } });
    await prisma.$disconnect();
  }
});
