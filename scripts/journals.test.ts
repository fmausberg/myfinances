import "dotenv/config";
import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { test } from "node:test";
import { prisma } from "../lib/prisma";
import { createOwnedCheckpoint } from "../lib/balance-service";
import { createOwnedTransaction, deleteOwnedTransaction, updateOwnedTransaction } from "../lib/transaction-service";
import { JournalError, deleteOwnedJournal, openTransactionJournal, saveOwnedJournal } from "../lib/journal-service";
import { isJournalBalanced } from "../lib/journal";

const iso = (day: number) => new Date(Date.UTC(2026, 10, day)).toISOString().slice(0, 10);

function form(values: Record<string, string>) {
  const data = new FormData();
  for (const [key, value] of Object.entries(values)) data.set(key, value);
  return data;
}

test("Journals", async (t) => {
  const suffix = randomUUID();
  const userIds: string[] = [];
  try {
    const owner = await prisma.user.create({ data: { name: "Journal test", email: `journal-${suffix}@example.com` } });
    const stranger = await prisma.user.create({ data: { name: "Other", email: `journal-other-${suffix}@example.com` } });
    userIds.push(owner.id, stranger.id);

    const account = (name: string, type: "EXPENSES" | "INCOME" | "LIQUID_ASSETS" | "OTHER_CURRENT_ASSETS", extra: Record<string, unknown> = {}) =>
      prisma.bookingAccount.create({ data: { name, type, ownerId: owner.id, ...extra } });
    async function newBucket(name: string) {
      const bookingAccount = await account(name, "LIQUID_ASSETS");
      return prisma.bucket.create({ data: { name, ownerId: owner.id, bookingAccountId: bookingAccount.id } });
    }
    const food = await account("Lebensmittel", "EXPENSES");
    const household = await account("Haushalt", "EXPENSES");
    const transit = await account("Geldtransit", "OTHER_CURRENT_ASSETS");
    const archived = await account("Alt", "EXPENSES", { isArchived: true });
    const group = await account("Gruppe", "EXPENSES");
    await account("Kind", "EXPENSES", { parentId: group.id });

    const spend = async (bucketId: string, amount = "50", day = 12) =>
      createOwnedTransaction(owner.id, form({ bucketId, date: iso(day), direction: "out", amount }));
    const lines = (journalId: string) => prisma.journalLine.findMany({ where: { journalId }, orderBy: [{ isTransactionLine: "desc" }, { position: "asc" }] });
    const line = (accountId: string, debit = "", credit = "", description = "") => ({ accountId, debit, credit, description });

    await t.test("booking creates one journal with the transaction line; repeated booking reuses it", async () => {
      const bucket = await newBucket("Giro");
      const transaction = await spend(bucket.id);
      const journal = await openTransactionJournal(owner.id, transaction.id);
      assert.equal((await openTransactionJournal(owner.id, transaction.id)).id, journal.id);
      const [only, ...rest] = await lines(journal.id);
      assert.equal(rest.length, 0);
      assert.equal(only.isTransactionLine, true);
      assert.equal(only.amount.toFixed(2), "-50.00");
      assert.equal(only.bookingAccountId, bucket.bookingAccountId);
      assert.equal(isJournalBalanced(await lines(journal.id)), false);
      await assert.rejects(openTransactionJournal(stranger.id, transaction.id), JournalError);
    });

    await t.test("split booking balances; saving replaces only counter lines", async () => {
      const bucket = await newBucket("Split");
      const journal = await openTransactionJournal(owner.id, (await spend(bucket.id)).id);
      await saveOwnedJournal(owner.id, journal.id, { description: "Wocheneinkauf", lines: [line(food.id, "30,00"), line(household.id, "20")] });
      let saved = await lines(journal.id);
      assert.deepEqual(saved.map((item) => item.amount.toFixed(2)), ["-50.00", "30.00", "20.00"]);
      assert.equal(isJournalBalanced(saved), true);
      assert.equal((await prisma.journal.findUniqueOrThrow({ where: { id: journal.id } })).description, "Wocheneinkauf");

      // Unbalanced journals may be saved (open), empty rows are ignored.
      await saveOwnedJournal(owner.id, journal.id, { description: "", lines: [line(food.id, "10"), line(""), line(transit.id, "", "5")] });
      saved = await lines(journal.id);
      assert.deepEqual(saved.map((item) => item.amount.toFixed(2)), ["-50.00", "10.00", "-5.00"]);
      assert.equal(isJournalBalanced(saved), false);
    });

    await t.test("validation and access", async () => {
      const bucket = await newBucket("Checks");
      const other = await newBucket("Andere");
      const journal = await openTransactionJournal(owner.id, (await spend(bucket.id)).id);
      for (const lineInput of [
        line(food.id), line(food.id, "1", "1"), line(food.id, "-5"), line(food.id, "0"), line(food.id, "1,234"), line("", "5"),
        line(archived.id, "5"), line(group.id, "5"), line(other.bookingAccountId, "5"), line(bucket.bookingAccountId, "5"),
      ]) {
        await assert.rejects(saveOwnedJournal(owner.id, journal.id, { description: "", lines: [lineInput] }), JournalError, JSON.stringify(lineInput));
      }
      await assert.rejects(saveOwnedJournal(owner.id, journal.id, { description: "", lines: "x" }), JournalError);
      await assert.rejects(saveOwnedJournal(stranger.id, journal.id, { description: "", lines: [] }), JournalError);
      await assert.rejects(deleteOwnedJournal(stranger.id, journal.id), JournalError);
    });

    await t.test("transaction line follows edits, balance adjustments and deletion", async () => {
      const bucket = await newBucket("Sync");
      const transaction = await spend(bucket.id);
      const journal = await openTransactionJournal(owner.id, transaction.id);
      await saveOwnedJournal(owner.id, journal.id, { description: "", lines: [line(food.id, "50")] });

      await updateOwnedTransaction(owner.id, transaction.id, form({ date: iso(14), direction: "out", amount: "60" }));
      const synced = await lines(journal.id);
      assert.equal(synced[0].amount.toFixed(2), "-60.00");
      assert.equal(isJournalBalanced(synced), false, "changed amount reopens the journal");
      assert.equal((await prisma.journal.findUniqueOrThrow({ where: { id: journal.id } })).date.toISOString().slice(0, 10), iso(14));

      const checkpoint = await createOwnedCheckpoint(owner.id, form({ bucketId: bucket.id, date: iso(20), balance: "0" }));
      const adjustmentJournal = await openTransactionJournal(owner.id, checkpoint.adjustmentId);
      assert.equal((await lines(adjustmentJournal.id))[0].amount.toFixed(2), "60.00", "opening balance");
      await spend(bucket.id, "15", 16);
      assert.equal((await lines(adjustmentJournal.id))[0].amount.toFixed(2), "75.00", "recalculated adjustment is mirrored");

      await deleteOwnedTransaction(owner.id, transaction.id);
      assert.equal(await prisma.journal.count({ where: { id: journal.id } }), 0);
      await deleteOwnedJournal(owner.id, adjustmentJournal.id);
      assert.equal(await prisma.transaction.count({ where: { id: checkpoint.adjustmentId } }), 1, "discarding keeps the transaction");
    });
  } finally {
    const buckets = await prisma.bucket.findMany({ where: { ownerId: { in: userIds } }, select: { id: true } });
    const bucketIds = buckets.map((item) => item.id);
    await prisma.journal.deleteMany({ where: { ownerId: { in: userIds } } });
    await prisma.balanceCheckpoint.deleteMany({ where: { bucketId: { in: bucketIds } } });
    await prisma.transaction.deleteMany({ where: { bucketId: { in: bucketIds } } });
    await prisma.bucket.deleteMany({ where: { ownerId: { in: userIds } } });
    await prisma.bookingAccount.updateMany({ where: { ownerId: { in: userIds } }, data: { parentId: null } });
    await prisma.bookingAccount.deleteMany({ where: { ownerId: { in: userIds } } });
    await prisma.user.deleteMany({ where: { id: { in: userIds } } });
    await prisma.$disconnect();
  }
});
