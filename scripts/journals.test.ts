import "dotenv/config";
import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { test } from "node:test";
import { prisma } from "../lib/prisma";
import { createOwnedCheckpoint } from "../lib/balance-service";
import { assignOwnedTransactionPartner, createOwnedTransaction, deleteOwnedTransaction, updateOwnedTransaction } from "../lib/transaction-service";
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

    const account = (name: string, type: "EXPENSES" | "INCOME" | "LIQUID_ASSETS" | "OTHER_CURRENT_ASSETS" | "LIABILITIES" | "PREPAYMENTS", extra: Record<string, unknown> = {}) =>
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

    await t.test("abweichendes Leistungsdatum splits into a transaction journal and an accrual journal", async () => {
      const bucket = await newBucket("Accrual");
      const payable = await account("Offene Rechnungen", "LIABILITIES");
      const prepaid = await account("Geleistete Anzahlungen", "PREPAYMENTS");
      const transaction = await spend(bucket.id, "50", 3);
      const journal = await openTransactionJournal(owner.id, transaction.id);
      const day = (date: Date) => date.toISOString().slice(0, 10);
      const accrualsOf = (id: string) => prisma.journal.findMany({ where: { accrualOfId: id }, include: { lines: { orderBy: { position: "asc" } } } });

      // Fee for October, charged on 3 November: expense on 31.10. against the liability.
      const october = new Date(Date.UTC(2026, 9, 31)).toISOString().slice(0, 10);
      await saveOwnedJournal(owner.id, journal.id, { description: "Kontoführung", lines: [line(food.id, "50")], accrual: { date: october, accountId: payable.id } });
      let cash = await lines(journal.id);
      assert.deepEqual(cash.map((item) => [item.bookingAccountId, item.amount.toFixed(2), item.isClearingLine]), [[bucket.bookingAccountId, "-50.00", false], [payable.id, "50.00", true]]);
      assert.equal(isJournalBalanced(cash), true);
      let [accrual, ...more] = await accrualsOf(journal.id);
      assert.equal(more.length, 0);
      assert.equal(day(accrual.date), october);
      assert.equal(accrual.transactionId, null);
      assert.equal(accrual.description, "Kontoführung");
      assert.deepEqual(accrual.lines.map((item) => [item.bookingAccountId, item.amount.toFixed(2), item.isClearingLine]), [[food.id, "50.00", false], [payable.id, "-50.00", true]]);

      // Saving again keeps the accrual journal; a partial split leaves the transaction journal open.
      const firstAccrualId = accrual.id;
      await saveOwnedJournal(owner.id, journal.id, { description: "", lines: [line(food.id, "30")], accrual: { date: iso(20), accountId: prepaid.id } });
      [accrual, ...more] = await accrualsOf(journal.id);
      assert.equal(more.length, 0);
      assert.equal(accrual.id, firstAccrualId);
      assert.equal(day(accrual.date), iso(20));
      assert.equal(isJournalBalanced(accrual.lines), true);
      cash = await lines(journal.id);
      assert.equal(isJournalBalanced(cash), false, "difference stays on the transaction journal");
      assert.equal(cash[1].amount.toFixed(2), "30.00");

      // The transaction sync moves the payment date only.
      await updateOwnedTransaction(owner.id, transaction.id, form({ date: iso(5), direction: "out", amount: "50" }));
      assert.equal(day((await prisma.journal.findUniqueOrThrow({ where: { id: journal.id } })).date), iso(5));
      assert.equal(day((await accrualsOf(journal.id))[0].date), iso(20));

      // Accrual journals are only written through their transaction journal.
      await assert.rejects(saveOwnedJournal(owner.id, accrual.id, { description: "", lines: [] }), JournalError);
      await assert.rejects(deleteOwnedJournal(owner.id, accrual.id), JournalError);

      // Validation.
      for (const input of [
        { date: iso(5), accountId: payable.id }, // same day as the payment
        { date: "2026-02-30", accountId: payable.id },
        { date: iso(20), accountId: "" },
        { date: iso(20), accountId: household.id }, // expense account is no clearing account
      ]) {
        await assert.rejects(saveOwnedJournal(owner.id, journal.id, { description: "", lines: [line(food.id, "50")], accrual: input }), JournalError, JSON.stringify(input));
      }
      await assert.rejects(saveOwnedJournal(owner.id, journal.id, { description: "", lines: [], accrual: { date: iso(20), accountId: payable.id } }), JournalError);
      await assert.rejects(saveOwnedJournal(owner.id, journal.id, { description: "", lines: [line(food.id, "5"), line(household.id, "", "5")], accrual: { date: iso(20), accountId: payable.id } }), JournalError);

      // Unchecking moves the counter lines back.
      await saveOwnedJournal(owner.id, journal.id, { description: "", lines: [line(food.id, "50")], accrual: null });
      assert.equal((await accrualsOf(journal.id)).length, 0);
      cash = await lines(journal.id);
      assert.deepEqual(cash.map((item) => [item.amount.toFixed(2), item.isClearingLine]), [["-50.00", false], ["50.00", false]]);

      // Discarding or deleting removes the accrual journal too.
      await saveOwnedJournal(owner.id, journal.id, { description: "", lines: [line(food.id, "50")], accrual: { date: october, accountId: payable.id } });
      const accrualId = (await accrualsOf(journal.id))[0].id;
      await deleteOwnedJournal(owner.id, journal.id);
      assert.equal(await prisma.journal.count({ where: { id: accrualId } }), 0);
      const again = await openTransactionJournal(owner.id, transaction.id);
      await saveOwnedJournal(owner.id, again.id, { description: "", lines: [line(food.id, "50")], accrual: { date: october, accountId: payable.id } });
      const againAccrual = (await accrualsOf(again.id))[0].id;
      await deleteOwnedTransaction(owner.id, transaction.id);
      assert.equal(await prisma.journal.count({ where: { id: { in: [again.id, againAccrual] } } }), 0);
    });

    await t.test("lines carry partners; new partners are created once; accrual clearing lines split by partner", async () => {
      const bucket = await newBucket("Partner");
      const payable = await account("Schulden", "LIABILITIES");
      const tim = await prisma.partner.create({ data: { ownerId: owner.id, name: "Tim Müller", type: "NATURAL_PERSON" } });
      const foreign = await prisma.partner.create({ data: { ownerId: stranger.id, name: "Fremd", type: "LEGAL_ENTITY" } });
      const transaction = await createOwnedTransaction(owner.id, form({ bucketId: bucket.id, date: iso(5), direction: "in", amount: "10" }));
      const journal = await openTransactionJournal(owner.id, transaction.id);
      const withPartner = (accountId: string, credit: string, partner: unknown) => ({ ...line(accountId, "", credit), partner });

      // Tim pays 10 €, owed half to Tim and half to Annika (new, typed in two rows).
      const annika = { name: "Annika", type: "NATURAL_PERSON" };
      await saveOwnedJournal(owner.id, journal.id, {
        description: "", lines: [withPartner(payable.id, "5", { id: tim.id }), withPartner(payable.id, "2", annika), withPartner(payable.id, "3", { ...annika, name: "annika " })],
      });
      const created = await prisma.partner.findMany({ where: { ownerId: owner.id, name: { equals: "Annika", mode: "insensitive" } } });
      assert.equal(created.length, 1);
      assert.equal(created[0].type, "NATURAL_PERSON");
      const counter = (await lines(journal.id)).filter((item) => !item.isTransactionLine);
      assert.deepEqual(counter.map((item) => item.partnerId), [tim.id, created[0].id, created[0].id]);
      assert.equal(isJournalBalanced(await lines(journal.id)), true);

      // Saving the same name again reuses the partner; a company of the same name is a different partner.
      await saveOwnedJournal(owner.id, journal.id, { description: "", lines: [withPartner(payable.id, "5", annika), withPartner(payable.id, "5", { name: "Annika", type: "LEGAL_ENTITY" })] });
      const annikas = await prisma.partner.findMany({ where: { ownerId: owner.id, name: "Annika" }, orderBy: { number: "asc" } });
      assert.deepEqual(annikas.map((item) => item.type), ["NATURAL_PERSON", "LEGAL_ENTITY"]);

      await assert.rejects(saveOwnedJournal(owner.id, journal.id, { description: "", lines: [withPartner(payable.id, "10", { id: foreign.id })] }), JournalError);
      await assert.rejects(saveOwnedJournal(owner.id, journal.id, { description: "", lines: [withPartner(payable.id, "10", { name: "X", type: "ALIEN" })] }), JournalError);

      // Accrual: one clearing line per partner on both journals, cancelling amounts dropped.
      const income = await account("Erstattungen", "INCOME");
      await saveOwnedJournal(owner.id, journal.id, {
        description: "", accrual: { date: iso(1), accountId: payable.id },
        lines: [withPartner(income.id, "6", { id: tim.id }), withPartner(income.id, "4", annika), { ...line(food.id, "1"), partner: null }, withPartner(food.id, "1", null)],
      });
      const clearing = (await lines(journal.id)).filter((item) => item.isClearingLine);
      assert.deepEqual(clearing.map((item) => [item.partnerId, item.amount.toFixed(2)]), [[tim.id, "-6.00"], [annikas[0].id, "-4.00"]]);
      const [accrual] = await prisma.journal.findMany({ where: { accrualOfId: journal.id }, include: { lines: { where: { isClearingLine: true }, orderBy: { position: "asc" } } } });
      assert.deepEqual(accrual.lines.map((item) => [item.partnerId, item.amount.toFixed(2)]), [[tim.id, "6.00"], [annikas[0].id, "4.00"]]);
      assert.equal(isJournalBalanced(await lines(journal.id)), true);

      // Transactions: assign, create new, clear; foreign partners are rejected; deleting a partner keeps the lines.
      await assignOwnedTransactionPartner(owner.id, transaction.id, { id: tim.id });
      assert.equal((await prisma.transaction.findUniqueOrThrow({ where: { id: transaction.id } })).counterpartyId, tim.id);
      await assignOwnedTransactionPartner(owner.id, transaction.id, { name: "Bäckerei Schmidt", type: "LEGAL_ENTITY" });
      const bakery = await prisma.partner.findFirstOrThrow({ where: { ownerId: owner.id, name: "Bäckerei Schmidt" } });
      assert.equal((await prisma.transaction.findUniqueOrThrow({ where: { id: transaction.id } })).counterpartyId, bakery.id);
      await assert.rejects(assignOwnedTransactionPartner(owner.id, transaction.id, { id: foreign.id }));
      await assert.rejects(assignOwnedTransactionPartner(stranger.id, transaction.id, null));
      await assignOwnedTransactionPartner(owner.id, transaction.id, null);
      assert.equal((await prisma.transaction.findUniqueOrThrow({ where: { id: transaction.id } })).counterpartyId, null);

      // Editing a manual booking keeps a hand-assigned partner while the name is unchanged.
      await assignOwnedTransactionPartner(owner.id, transaction.id, { id: tim.id });
      await updateOwnedTransaction(owner.id, transaction.id, form({ date: iso(5), direction: "in", amount: "10" }));
      assert.equal((await prisma.transaction.findUniqueOrThrow({ where: { id: transaction.id } })).counterpartyId, tim.id);

      await prisma.partner.delete({ where: { id: tim.id } });
      assert.equal((await lines(journal.id)).filter((item) => item.isClearingLine).length, 2);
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
