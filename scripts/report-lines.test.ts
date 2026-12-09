import "dotenv/config";
import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { test } from "node:test";
import { prisma } from "../lib/prisma";
import { createOwnedTransaction } from "../lib/transaction-service";
import { createOwnedJournal, openTransactionJournal, saveOwnedJournal } from "../lib/journal-service";
import { loadReportLines } from "../lib/report-lines";

function form(values: Record<string, string>) {
  const data = new FormData();
  for (const [key, value] of Object.entries(values)) data.set(key, value);
  return data;
}

test("Report lines", async (t) => {
  const userIds: string[] = [];
  try {
    const owner = await prisma.user.create({ data: { name: "RL test", email: `rl-${randomUUID()}@example.com` } });
    userIds.push(owner.id);
    const account = (name: string, type: "INCOME" | "EXPENSES" | "LIQUID_ASSETS" | "EQUITY" | "RECEIVABLES", parentId?: string) =>
      prisma.bookingAccount.create({ data: { name, type, ownerId: owner.id, parentId } });
    const giro = await account("Giro", "LIQUID_ASSETS");
    const bucket = await prisma.bucket.create({ data: { name: "Giro", ownerId: owner.id, bookingAccountId: giro.id } });
    const opening = await account("Anfangsbestand", "EQUITY");
    const salary = await account("Gehalt", "INCOME");
    const gifts = await account("Geschenke und Spenden", "EXPENSES");
    const dinner = await account("Einladung und Bewirtung", "EXPENSES", gifts.id);
    const receivable = await account("Forderungen", "RECEIVABLES");
    const employer = await prisma.partner.create({ data: { name: "Arbeitgeber", type: "LEGAL_ENTITY", ownerId: owner.id } });
    const friend = await prisma.partner.create({ data: { name: "Freundin", type: "NATURAL_PERSON", ownerId: owner.id } });

    async function book(date: string, direction: "in" | "out", amount: string, accountId: string, partnerId?: string) {
      const transaction = await createOwnedTransaction(owner.id, form({ bucketId: bucket.id, date, direction, amount }));
      if (partnerId) await prisma.transaction.update({ where: { id: transaction.id }, data: { counterpartyId: partnerId } });
      const { id } = await openTransactionJournal(owner.id, transaction.id);
      await saveOwnedJournal(owner.id, id, { description: "", lines: [{ accountId, debit: direction === "out" ? amount : "", credit: direction === "in" ? amount : "", description: "" }] });
    }
    await book("2025-12-31", "in", "500", opening.id);
    await book("2026-01-31", "in", "3000", salary.id, employer.id);
    await book("2026-08-02", "out", "40", dinner.id, friend.id);
    await book("2026-08-20", "out", "10", dinner.id);
    await createOwnedJournal(owner.id, {
      date: "2026-08-05", description: "Auslage",
      lines: [
        { accountId: receivable.id, debit: "24", credit: "", description: "" },
        { accountId: salary.id, debit: "", credit: "24", description: "" },
      ],
    });

    const load = (search: Record<string, string>) => loadReportLines(owner.id, search);

    await t.test("income statement: a parent account sums its sub-accounts, expenses are positive", async () => {
      const data = await load({ report: "income", account: gifts.id, from: "2026-08-01", to: "2026-08-31" });
      assert.ok(data);
      assert.equal(data.total, 5000);
      assert.deepEqual(data.lines.map((line) => [line.effect, line.running, line.effectivePartner?.name ?? null, line.partnerSource]), [
        [4000, 4000, "Freundin", "transaction"],
        [1000, 5000, null, null],
      ]);
    });

    await t.test("income statement: partner filter and without partner", async () => {
      assert.equal((await load({ report: "income", account: dinner.id, partner: friend.id, from: "2026-01-01", to: "2026-12-31" }))?.total, 4000);
      assert.equal((await load({ report: "income", account: dinner.id, partner: "none", from: "2026-01-01", to: "2026-12-31" }))?.total, 1000);
      const income = await load({ report: "income", types: "INCOME", from: "2026-01-01", to: "2026-12-31" });
      assert.equal(income?.total, 302400);
      // Result: income − expenses.
      assert.equal((await load({ report: "income", types: "INCOME,EXPENSES", from: "2026-01-01", to: "2026-12-31" }))?.total, 297400);
    });

    await t.test("balance sheet: a balance holds every line up to the day, without partner included", async () => {
      const giroLines = await load({ report: "balance", account: giro.id, to: "2026-08-31" });
      assert.equal(giroLines?.total, 50000 + 300000 - 4000 - 1000);
      assert.equal(giroLines?.count, 4);
      const open = await load({ report: "balance", account: receivable.id, partner: "none", to: "2026-08-31" });
      assert.equal(open?.total, 2400);
      assert.equal(open?.lines[0].journal.description, "Auslage");
      assert.equal(open?.lines[0].transaction, null);
      assert.equal((await load({ report: "balance", account: receivable.id, to: "2026-07-31" }))?.total, 0);
      assert.equal((await load({ report: "balance", types: "INCOME,EXPENSES", to: "2026-12-31" }))?.total, 297400);
    });

    await t.test("foreign or invalid parameters find nothing", async () => {
      assert.equal(await loadReportLines("someone-else", { report: "income", account: gifts.id, to: "2026-12-31" }), null);
      assert.equal(await load({ report: "income", account: gifts.id, to: "2026-13-45" }), null);
      assert.equal(await load({ report: "income", to: "2026-12-31" }), null);
      assert.equal(await load({ report: "income", account: gifts.id, partner: "unknown", to: "2026-12-31" }), null);
    });
  } finally {
    await prisma.journal.deleteMany({ where: { ownerId: { in: userIds } } });
    await prisma.transaction.deleteMany({ where: { bucket: { ownerId: { in: userIds } } } });
    await prisma.bucket.deleteMany({ where: { ownerId: { in: userIds } } });
    await prisma.partner.deleteMany({ where: { ownerId: { in: userIds } } });
    await prisma.bookingAccount.updateMany({ where: { ownerId: { in: userIds } }, data: { parentId: null } });
    await prisma.bookingAccount.deleteMany({ where: { ownerId: { in: userIds } } });
    await prisma.user.deleteMany({ where: { id: { in: userIds } } });
    await prisma.$disconnect();
  }
});
