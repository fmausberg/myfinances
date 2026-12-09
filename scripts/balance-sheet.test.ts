import "dotenv/config";
import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { test } from "node:test";
import { prisma } from "../lib/prisma";
import { createOwnedTransaction } from "../lib/transaction-service";
import { createOwnedJournal, openTransactionJournal, saveOwnedJournal } from "../lib/journal-service";
import { loadBalanceSheet } from "../lib/balance-sheet";

function form(values: Record<string, string>) {
  const data = new FormData();
  for (const [key, value] of Object.entries(values)) data.set(key, value);
  return data;
}

test("Balance sheet", async (t) => {
  const userIds: string[] = [];
  try {
    const owner = await prisma.user.create({ data: { name: "BS test", email: `bs-${randomUUID()}@example.com` } });
    userIds.push(owner.id);
    const account = (name: string, type: "INCOME" | "EXPENSES" | "LIQUID_ASSETS" | "EQUITY" | "LIABILITIES" | "RECEIVABLES") =>
      prisma.bookingAccount.create({ data: { name, type, ownerId: owner.id } });
    const giro = await account("Giro", "LIQUID_ASSETS");
    const bucket = await prisma.bucket.create({ data: { name: "Giro", ownerId: owner.id, bookingAccountId: giro.id } });
    const opening = await account("Anfangsbestand", "EQUITY");
    const salary = await account("Gehalt", "INCOME");
    const rent = await account("Miete", "EXPENSES");
    const loan = await account("Kredit", "LIABILITIES");
    const employer = await prisma.partner.create({ data: { name: "Arbeitgeber", type: "LEGAL_ENTITY", ownerId: owner.id } });

    async function book(date: string, direction: "in" | "out", amount: string, accountId: string | null, partnerId?: string) {
      const transaction = await createOwnedTransaction(owner.id, form({ bucketId: bucket.id, date, direction, amount }));
      if (partnerId) await prisma.transaction.update({ where: { id: transaction.id }, data: { counterpartyId: partnerId } });
      const { id } = await openTransactionJournal(owner.id, transaction.id);
      if (accountId) await saveOwnedJournal(owner.id, id, { description: "", lines: [{ accountId, debit: direction === "out" ? amount : "", credit: direction === "in" ? amount : "", description: "" }] });
    }
    await book("2025-12-31", "in", "500", opening.id); // opening balance, before the range
    await book("2026-01-31", "in", "3000", salary.id, employer.id);
    await book("2026-02-01", "out", "1000", rent.id);
    await book("2026-02-10", "in", "2000", loan.id);
    await book("2026-03-01", "out", "7", null); // open journal: transaction line only
    await book("2027-01-01", "out", "99", rent.id); // after the range

    await t.test("loads opening values, daily changes per partner and the folded result", async () => {
      const data = await loadBalanceSheet(owner.id, "2026-01-01", "2026-12-31");
      const name = (id: string | null) => id === null ? "result" : id === giro.id ? "giro" : id === opening.id ? "opening" : id === loan.id ? "loan" : id;
      const sorted = data.values.map((value) => `${name(value.accountId)} ${value.partnerId === employer.id ? "employer" : value.partnerId ?? "-"} ${value.day ?? "open"} ${value.cents}`).sort();
      assert.deepEqual(sorted, [
        "giro - 2026-02-01 -100000",
        "giro - 2026-02-10 200000",
        "giro - 2026-03-01 -700",
        "giro - open 50000",
        "giro employer 2026-01-31 300000",
        "loan - 2026-02-10 200000",
        "opening - open 50000",
        "result - 2026-01-31 300000",
        "result - 2026-02-01 -100000",
      ]);
      assert.deepEqual(data.partners, [{ id: employer.id, name: "Arbeitgeber" }]);
      assert.equal(data.accounts.length, 3);
      assert.equal(data.openJournals, 1);
      assert.equal(data.unbookedTransactions, 0);
      assert.deepEqual(data.currencies, ["EUR"]);
    });

    await t.test("a receivable of a journal without transaction is shown under the partner of its line", async () => {
      const receivable = await account("Forderungen", "RECEIVABLES");
      const allowance = await account("Verpflegungspauschalen", "INCOME");
      await createOwnedJournal(owner.id, {
        date: "2026-10-05", description: "Dienstreise",
        lines: [
          { accountId: receivable.id, debit: "28", credit: "", description: "", partner: { id: employer.id } },
          { accountId: allowance.id, debit: "", credit: "28", description: "" },
        ],
      });
      const data = await loadBalanceSheet(owner.id, "2026-10-01", "2026-10-31");
      assert.deepEqual(data.values.filter((value) => value.accountId === receivable.id), [{ accountId: receivable.id, partnerId: employer.id, day: "2026-10-05", cents: 2800 }]);
      assert.ok(data.values.some((value) => value.accountId === null && value.day === "2026-10-05" && value.cents === 2800));
    });
  } finally {
    await prisma.journal.deleteMany({ where: { ownerId: { in: userIds } } });
    await prisma.transaction.deleteMany({ where: { bucket: { ownerId: { in: userIds } } } });
    await prisma.bucket.deleteMany({ where: { ownerId: { in: userIds } } });
    await prisma.partner.deleteMany({ where: { ownerId: { in: userIds } } });
    await prisma.bookingAccount.deleteMany({ where: { ownerId: { in: userIds } } });
    await prisma.user.deleteMany({ where: { id: { in: userIds } } });
    await prisma.$disconnect();
  }
});
