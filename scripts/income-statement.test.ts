import "dotenv/config";
import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { test } from "node:test";
import { prisma } from "../lib/prisma";
import { createOwnedTransaction } from "../lib/transaction-service";
import { openTransactionJournal, saveOwnedJournal } from "../lib/journal-service";
import { loadIncomeStatement, readRange } from "../lib/income-statement";

function form(values: Record<string, string>) {
  const data = new FormData();
  for (const [key, value] of Object.entries(values)) data.set(key, value);
  return data;
}

test("Income statement", async (t) => {
  const userIds: string[] = [];
  try {
    const owner = await prisma.user.create({ data: { name: "IS test", email: `is-${randomUUID()}@example.com` } });
    userIds.push(owner.id);
    const account = (name: string, type: "INCOME" | "EXPENSES" | "LIQUID_ASSETS", parentId?: string) =>
      prisma.bookingAccount.create({ data: { name, type, ownerId: owner.id, parentId } });
    const giro = await account("Giro", "LIQUID_ASSETS");
    const bucket = await prisma.bucket.create({ data: { name: "Giro", ownerId: owner.id, bookingAccountId: giro.id } });
    const salary = await account("Gehalt", "INCOME");
    const living = await account("Wohnen", "EXPENSES");
    const rent = await account("Miete", "EXPENSES", living.id);

    async function book(date: string, direction: "in" | "out", amount: string, accountId: string, journal = true) {
      const transaction = await createOwnedTransaction(owner.id, form({ bucketId: bucket.id, date, direction, amount }));
      if (!journal) return;
      const { id } = await openTransactionJournal(owner.id, transaction.id);
      await saveOwnedJournal(owner.id, id, { description: "", lines: [{ accountId, debit: direction === "out" ? amount : "", credit: direction === "in" ? amount : "", description: "" }] });
    }
    await book("2026-01-31", "in", "3000", salary.id);
    await book("2026-02-01", "out", "1000", rent.id);
    await book("2026-02-15", "out", "20", rent.id, false); // unbooked
    await book("2025-12-31", "out", "999", rent.id); // outside range

    await t.test("aggregates signed values per account and day within the range", async () => {
      const data = await loadIncomeStatement(owner.id, "2026-01-01", "2026-12-31");
      const sorted = data.values.map((value) => `${value.accountId === salary.id ? "salary" : "rent"} ${value.day} ${value.cents}`).sort();
      assert.deepEqual(sorted, ["rent 2026-02-01 100000", "salary 2026-01-31 300000"]);
      assert.equal(data.unbookedTransactions, 1);
      assert.equal(data.openJournals, 0);
      assert.deepEqual(data.currencies, ["EUR"]);
      assert.equal(data.accounts.length, 3);
    });

    await t.test("range parsing", () => {
      assert.deepEqual(readRange("2026-03-01", "2026-01-01"), { from: "2026-01-01", to: "2026-03-01", capped: false });
      assert.equal(readRange("2026-02-30", undefined).from.endsWith("-01-01"), true);
      assert.deepEqual(readRange("2000-01-01", "2030-01-01"), { from: "2000-01-01", to: "2009-12-31", capped: true });
    });
  } finally {
    await prisma.journal.deleteMany({ where: { ownerId: { in: userIds } } });
    await prisma.transaction.deleteMany({ where: { bucket: { ownerId: { in: userIds } } } });
    await prisma.bucket.deleteMany({ where: { ownerId: { in: userIds } } });
    await prisma.bookingAccount.updateMany({ where: { ownerId: { in: userIds } }, data: { parentId: null } });
    await prisma.bookingAccount.deleteMany({ where: { ownerId: { in: userIds } } });
    await prisma.user.deleteMany({ where: { id: { in: userIds } } });
    await prisma.$disconnect();
  }
});
