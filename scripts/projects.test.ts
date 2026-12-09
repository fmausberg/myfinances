import "dotenv/config";
import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { test } from "node:test";
import { prisma } from "../lib/prisma";
import { createOwnedTransaction } from "../lib/transaction-service";
import { JournalError, openTransactionJournal, saveOwnedJournal } from "../lib/journal-service";
import { loadIncomeStatement } from "../lib/income-statement";
import { loadBalanceSheet } from "../lib/balance-sheet";
import { projectOptions, projectWithDescendants } from "../lib/project";

function form(values: Record<string, string>) {
  const data = new FormData();
  for (const [key, value] of Object.entries(values)) data.set(key, value);
  return data;
}

test("Projects", async (t) => {
  const userIds: string[] = [];
  try {
    const owner = await prisma.user.create({ data: { name: "Project test", email: `project-${randomUUID()}@example.com` } });
    const stranger = await prisma.user.create({ data: { name: "Other", email: `project-other-${randomUUID()}@example.com` } });
    userIds.push(owner.id, stranger.id);
    const account = (name: string, type: "INCOME" | "EXPENSES" | "LIQUID_ASSETS" | "NON_CURRENT_ASSETS" | "LIABILITIES" | "RECEIVABLES" | "PREPAYMENTS") =>
      prisma.bookingAccount.create({ data: { name, type, ownerId: owner.id } });
    const giro = await account("Giro", "LIQUID_ASSETS");
    const bucket = await prisma.bucket.create({ data: { name: "Giro", ownerId: owner.id, bookingAccountId: giro.id } });
    const property = await account("Wohnung", "NON_CURRENT_ASSETS");
    const rentIncome = await account("Mieteinnahmen", "INCOME");
    const upkeep = await account("Instandhaltung", "EXPENSES");
    const hotel = await account("Unterkunft", "EXPENSES");
    const receivable = await account("Forderungen", "RECEIVABLES");
    const prepaid = await account("Geleistete Anzahlungen", "PREPAYMENTS");

    const project = (name: string, parentId: string | null = null, ownerId = owner.id) => prisma.project.create({ data: { name, parentId, ownerId } });
    const realEstate = await project("Immobilien");
    const flatA = await project("Wohnung A", realEstate.id);
    const flatB = await project("Wohnung B", realEstate.id);
    const trip = await project("Kroatien");
    const foreign = await project("Fremd", null, stranger.id);

    type Line = { accountId: string; debit?: string; credit?: string; projectId?: string | null; service?: { date: string } | { from: string; to: string } | null };
    async function book(date: string, direction: "in" | "out", amount: string, lines: Line[], accrualAccounts?: Record<string, string>) {
      const transaction = await createOwnedTransaction(owner.id, form({ bucketId: bucket.id, date, direction, amount }));
      const { id } = await openTransactionJournal(owner.id, transaction.id);
      await saveOwnedJournal(owner.id, id, {
        description: "", accrualAccounts,
        lines: lines.map((line) => ({ debit: "", credit: "", description: "", ...line })),
      });
      return id;
    }

    await t.test("tree helpers label paths and collect sub-projects", () => {
      const all = [realEstate, flatA, flatB, trip].map((item) => ({ ...item }));
      assert.deepEqual(projectOptions(all).map((option) => [option.label, option.depth]), [
        ["Immobilien", 0], ["Immobilien › Wohnung A", 1], ["Immobilien › Wohnung B", 1], ["Kroatien", 0],
      ]);
      assert.deepEqual(projectWithDescendants(realEstate.id, all).sort(), [realEstate.id, flatA.id, flatB.id].sort());
    });

    await t.test("journal lines keep their project; foreign projects are rejected", async () => {
      const id = await book("2026-01-10", "out", "200000", [{ accountId: property.id, debit: "200000", projectId: flatA.id }]);
      const [line] = await prisma.journalLine.findMany({ where: { journalId: id, isTransactionLine: false } });
      assert.equal(line.projectId, flatA.id);
      const transaction = await createOwnedTransaction(owner.id, form({ bucketId: bucket.id, date: "2026-01-11", direction: "out", amount: "5" }));
      const journal = await openTransactionJournal(owner.id, transaction.id);
      await assert.rejects(saveOwnedJournal(owner.id, journal.id, { description: "", lines: [{ accountId: upkeep.id, debit: "5", credit: "", description: "", projectId: foreign.id }] }), JournalError);
    });

    await t.test("clearing lines inherit the project and are split per project", async () => {
      // Prepaid upkeep for both flats, serviced next month.
      const id = await book("2026-02-15", "out", "300", [
        { accountId: upkeep.id, debit: "100", projectId: flatA.id, service: { date: "2026-03-31" } },
        { accountId: upkeep.id, debit: "200", projectId: flatB.id, service: { date: "2026-03-31" } },
      ], { outAfter: prepaid.id });
      const clearing = await prisma.journalLine.findMany({ where: { journalId: id, isClearingLine: true }, orderBy: { position: "asc" } });
      assert.deepEqual(clearing.map((line) => [line.projectId, line.amount.toFixed(2)]), [[flatA.id, "100.00"], [flatB.id, "200.00"]]);
      const accrual = await prisma.journal.findFirstOrThrow({ where: { accrualOfId: id }, include: { lines: { orderBy: { position: "asc" } } } });
      assert.deepEqual(accrual.lines.map((line) => [line.projectId, line.amount.toFixed(2)]), [
        [flatA.id, "100.00"], [flatB.id, "200.00"], [flatA.id, "-100.00"], [flatB.id, "-200.00"],
      ]);
    });

    await t.test("rent and a shared trip", async () => {
      await book("2026-04-01", "in", "800", [{ accountId: rentIncome.id, credit: "800", projectId: flatA.id }]);
      // Hotel for four: own share is an expense, the rest is owed by the friends.
      await book("2026-07-01", "out", "1000", [
        { accountId: hotel.id, debit: "250", projectId: trip.id },
        { accountId: receivable.id, debit: "750", projectId: trip.id },
      ]);
      await book("2026-07-20", "in", "750", [{ accountId: receivable.id, credit: "750", projectId: trip.id }]);
    });

    await t.test("income statement of a project includes its sub-projects only", async () => {
      const sums = async (ids: string[] | null) => {
        const data = await loadIncomeStatement(owner.id, "2026-01-01", "2026-12-31", ids);
        const result = new Map<string, number>();
        for (const value of data.values) result.set(value.accountId, (result.get(value.accountId) ?? 0) + value.cents);
        return { result: Object.fromEntries(result), unbooked: data.unbookedTransactions, open: data.openJournals };
      };
      const all = await prisma.project.findMany({ where: { ownerId: owner.id } });
      assert.deepEqual((await sums(projectWithDescendants(realEstate.id, all))).result, { [upkeep.id]: 30000, [rentIncome.id]: 80000 });
      assert.deepEqual((await sums([flatB.id])).result, { [upkeep.id]: 20000 });
      assert.deepEqual((await sums([trip.id])).result, { [hotel.id]: 25000 });
      // The rejected journal above stays open, but holds no project line.
      const everything = await sums(null);
      assert.equal(everything.open, 1);
      assert.equal((await sums([trip.id])).open, 0);
      assert.equal((await sums([trip.id])).unbooked, 0);
    });

    await t.test("balance sheet of a project derives its capital from the private side", async () => {
      const capitalOf = async (ids: string[], to = "2026-12-31") => {
        const data = await loadBalanceSheet(owner.id, "2026-01-01", to, ids);
        return (data.capital ?? []).reduce((sum, value) => sum + value.cents, 0);
      };
      // Flat A: 200,000 bought + 100 upkeep paid − 800 rent taken out.
      assert.equal(await capitalOf([flatA.id]), 20000000 + 10000 - 80000);
      // Trip: 1,000 paid, 750 repaid: the own share remains.
      assert.equal(await capitalOf([trip.id], "2026-07-10"), 100000);
      assert.equal(await capitalOf([trip.id]), 25000);
      // Without a project there is no derived capital.
      assert.equal((await loadBalanceSheet(owner.id, "2026-01-01", "2026-12-31")).capital, null);
      // Assets of the project only: the flat, but not the bank account.
      const data = await loadBalanceSheet(owner.id, "2026-01-01", "2026-12-31", [flatA.id]);
      assert.equal(data.values.some((value) => value.accountId === giro.id), false);
      assert.equal(data.values.filter((value) => value.accountId === property.id).reduce((sum, value) => sum + value.cents, 0), 20000000);
    });
  } finally {
    await prisma.journal.deleteMany({ where: { ownerId: { in: userIds } } });
    await prisma.transaction.deleteMany({ where: { bucket: { ownerId: { in: userIds } } } });
    await prisma.bucket.deleteMany({ where: { ownerId: { in: userIds } } });
    await prisma.project.updateMany({ where: { ownerId: { in: userIds } }, data: { parentId: null } });
    await prisma.project.deleteMany({ where: { ownerId: { in: userIds } } });
    await prisma.bookingAccount.deleteMany({ where: { ownerId: { in: userIds } } });
    await prisma.user.deleteMany({ where: { id: { in: userIds } } });
    await prisma.$disconnect();
  }
});
