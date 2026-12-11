import "dotenv/config";
import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { test } from "node:test";
import { prisma } from "../lib/prisma";
import { createOwnedCheckpoint } from "../lib/balance-service";
import { assignOwnedTransactionPartner, createOwnedTransaction, deleteOwnedTransaction, updateOwnedTransaction } from "../lib/transaction-service";
import { JournalError, createOwnedJournal, deleteOwnedJournal, openTransactionJournal, saveOwnedJournal } from "../lib/journal-service";
import { collectEditorLines, isJournalBalanced, type LineService } from "../lib/journal";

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

    const account = (name: string, type: "EXPENSES" | "INCOME" | "LIQUID_ASSETS" | "OTHER_CURRENT_ASSETS" | "LIABILITIES" | "PREPAYMENTS" | "RECEIVABLES", extra: Record<string, unknown> = {}) =>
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
    const on = (service: LineService, item: ReturnType<typeof line>) => ({ ...item, service });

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
      await saveOwnedJournal(owner.id, journal.id, { description: "Kontoführung", lines: [on({ date: october }, line(food.id, "50"))], accrualAccounts: { outBefore: payable.id } });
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
      await saveOwnedJournal(owner.id, journal.id, { description: "", lines: [on({ date: iso(20) }, line(food.id, "30"))], accrualAccounts: { outAfter: prepaid.id } });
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
      for (const [service, accrualAccounts] of [
        [{ date: "2026-02-30" }, { outAfter: prepaid.id }],
        [{ date: iso(20) }, {}], // no clearing account for the case
        [{ date: iso(20) }, { outBefore: payable.id }], // account given for another case only
        [{ date: iso(20) }, { outAfter: household.id }], // expense account is no clearing account
        [{ from: "2027-03", to: "2027-01" }, { outAfter: prepaid.id }],
        [{ from: "2027-01", to: "2032-01" }, { outAfter: prepaid.id }], // more than 60 months
        [{ from: "2027-13", to: "2028-01" }, { outAfter: prepaid.id }],
      ] as const) {
        await assert.rejects(saveOwnedJournal(owner.id, journal.id, { description: "", lines: [on(service, line(food.id, "50"))], accrualAccounts }), JournalError, JSON.stringify(service));
      }
      await assert.rejects(saveOwnedJournal(owner.id, journal.id, { description: "", lines: [on({ from: "2027-01", to: "2027-12" }, line(food.id, "0,05"))], accrualAccounts: { outAfter: prepaid.id } }), JournalError, "too small to spread");

      // A service day equal to the payment day needs no accrual; lines that cancel out need no clearing.
      await saveOwnedJournal(owner.id, journal.id, { description: "", lines: [on({ date: iso(5) }, line(food.id, "50"))], accrualAccounts: {} });
      assert.equal((await accrualsOf(journal.id)).length, 0);
      await saveOwnedJournal(owner.id, journal.id, { description: "", lines: [on({ date: iso(20) }, line(food.id, "5")), on({ date: iso(20) }, line(household.id, "", "5"))], accrualAccounts: {} });
      const [cancelling] = await accrualsOf(journal.id);
      assert.deepEqual(cancelling.lines.map((item) => item.isClearingLine), [false, false]);
      assert.equal(isJournalBalanced(cancelling.lines), true);

      // Unchecking moves the counter lines back.
      await saveOwnedJournal(owner.id, journal.id, { description: "", lines: [line(food.id, "50")], accrualAccounts: null });
      assert.equal((await accrualsOf(journal.id)).length, 0);
      cash = await lines(journal.id);
      assert.deepEqual(cash.map((item) => [item.amount.toFixed(2), item.isClearingLine]), [["-50.00", false], ["50.00", false]]);

      // Discarding or deleting removes the accrual journal too.
      await saveOwnedJournal(owner.id, journal.id, { description: "", lines: [on({ date: october }, line(food.id, "50"))], accrualAccounts: { outBefore: payable.id } });
      const accrualId = (await accrualsOf(journal.id))[0].id;
      await deleteOwnedJournal(owner.id, journal.id);
      assert.equal(await prisma.journal.count({ where: { id: accrualId } }), 0);
      const again = await openTransactionJournal(owner.id, transaction.id);
      await saveOwnedJournal(owner.id, again.id, { description: "", lines: [on({ date: october }, line(food.id, "50"))], accrualAccounts: { outBefore: payable.id } });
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
        description: "", accrualAccounts: { inBefore: payable.id },
        lines: [withPartner(income.id, "6", { id: tim.id }), withPartner(income.id, "4", annika), { ...line(food.id, "1"), partner: null }, withPartner(food.id, "1", null)]
          .map((item) => ({ ...item, service: { date: iso(1) } })),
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

    await t.test("Leistungsdatum per line: salary for two months paid later is booked on each month", async () => {
      const bucket = await newBucket("Gehalt");
      const salary = await account("Gehalt", "INCOME");
      const tax = await account("Lohnsteuer", "EXPENSES");
      const social = await account("Sozialversicherung", "EXPENSES");
      const receivable = await account("Ausstehende Einnahmen", "RECEIVABLES");
      const transaction = await createOwnedTransaction(owner.id, form({ bucketId: bucket.id, date: "2026-09-10", direction: "in", amount: "5000" }));
      const journal = await openTransactionJournal(owner.id, transaction.id);
      const month = (date: string) => [
        on({ date }, line(salary.id, "", "4000")), on({ date }, line(tax.id, "900")), on({ date }, line(social.id, "600")),
      ];
      await saveOwnedJournal(owner.id, journal.id, { description: "Gehalt", lines: [...month("2026-07-31"), ...month("2026-08-31")], accrualAccounts: { inBefore: receivable.id } });

      const accruals = await prisma.journal.findMany({ where: { accrualOfId: journal.id }, orderBy: { date: "asc" }, include: { lines: { orderBy: { position: "asc" } } } });
      assert.deepEqual(accruals.map((item) => item.date.toISOString().slice(0, 10)), ["2026-07-31", "2026-08-31"]);
      for (const accrual of accruals) {
        assert.deepEqual(accrual.lines.map((item) => [item.bookingAccountId, item.amount.toFixed(2)]),
          [[salary.id, "-4000.00"], [tax.id, "900.00"], [social.id, "600.00"], [receivable.id, "2500.00"]]);
      }
      const cash = await lines(journal.id);
      assert.deepEqual(cash.map((item) => [item.bookingAccountId, item.amount.toFixed(2), item.description]),
        [[bucket.bookingAccountId, "5000.00", null], [receivable.id, "-2500.00", "Leistung am 31.07.2026"], [receivable.id, "-2500.00", "Leistung am 31.08.2026"]]);
      assert.equal(isJournalBalanced(cash), true);

      // Saving again keeps both accrual journals.
      await saveOwnedJournal(owner.id, journal.id, { description: "Gehalt", lines: [...month("2026-07-31"), ...month("2026-08-31")], accrualAccounts: { inBefore: receivable.id } });
      const again = await prisma.journal.findMany({ where: { accrualOfId: journal.id }, orderBy: { date: "asc" }, select: { id: true } });
      assert.deepEqual(again.map((item) => item.id), accruals.map((item) => item.id));
    });

    await t.test("gleichmäßig verteilen books equal monthly shares on each ultimo, leftover cents first", async () => {
      const bucket = await newBucket("Abo");
      const streaming = await account("Streaming", "EXPENSES");
      const prepaid = await account("Geleistete Anzahlungen", "PREPAYMENTS");
      const transaction = await createOwnedTransaction(owner.id, form({ bucketId: bucket.id, date: "2026-12-15", direction: "out", amount: "120" }));
      const journal = await openTransactionJournal(owner.id, transaction.id);
      const accrualsOf = () => prisma.journal.findMany({ where: { accrualOfId: journal.id }, orderBy: { date: "asc" }, include: { lines: { orderBy: { position: "asc" } } } });

      await saveOwnedJournal(owner.id, journal.id, { description: "", lines: [on({ from: "2027-01", to: "2027-12" }, line(streaming.id, "120"))], accrualAccounts: { outAfter: prepaid.id } });
      let accruals = await accrualsOf();
      assert.equal(accruals.length, 12);
      assert.deepEqual(accruals.map((item) => item.date.toISOString().slice(0, 10)), [
        "2027-01-31", "2027-02-28", "2027-03-31", "2027-04-30", "2027-05-31", "2027-06-30",
        "2027-07-31", "2027-08-31", "2027-09-30", "2027-10-31", "2027-11-30", "2027-12-31",
      ]);
      for (const accrual of accruals) {
        assert.deepEqual(accrual.lines.map((item) => [item.bookingAccountId, item.amount.toFixed(2)]), [[streaming.id, "10.00"], [prepaid.id, "-10.00"]]);
      }
      assert.equal(isJournalBalanced(await lines(journal.id)), true);

      // 100 € over three months: the first month takes the leftover cent; unused accrual journals are removed.
      await saveOwnedJournal(owner.id, journal.id, {
        description: "", lines: [on({ from: "2027-01", to: "2027-03" }, line(streaming.id, "100")), on({ date: "2027-01-31" }, line(streaming.id, "20", "", "Gebühr"))],
        accrualAccounts: { outAfter: prepaid.id },
      });
      accruals = await accrualsOf();
      assert.equal(accruals.length, 3);
      assert.deepEqual(accruals.map((item) => item.lines.filter((piece) => !piece.isClearingLine).map((piece) => piece.amount.toFixed(2))), [["33.34", "20.00"], ["33.33"], ["33.33"]]);

      // The editor gets the spread back as one line.
      const pieces = accruals.flatMap((accrual) => accrual.lines.filter((piece) => !piece.isClearingLine).map((piece) => ({ line: piece, day: accrual.date.toISOString().slice(0, 10) })));
      assert.deepEqual(collectEditorLines(pieces), [
        { accountId: streaming.id, amount: "100.00", description: null, partnerId: null, projectId: null, service: { from: "2027-01", to: "2027-03" }, purposeAccountId: null, split: null },
        { accountId: streaming.id, amount: "20.00", description: "Gebühr", partnerId: null, projectId: null, service: { date: "2027-01-31" }, purposeAccountId: null, split: null },
      ]);
    });

    await t.test("a spread around the payment uses one clearing account per case and books the payment month directly", async () => {
      const bucket = await newBucket("Strom");
      const power = await account("Strom", "EXPENSES");
      const payable = await account("Offene Rechnungen", "LIABILITIES");
      const prepaid = await account("Geleistete Anzahlungen", "PREPAYMENTS");
      const transaction = await createOwnedTransaction(owner.id, form({ bucketId: bucket.id, date: "2026-02-15", direction: "out", amount: "90" }));
      const journal = await openTransactionJournal(owner.id, transaction.id);
      const input = (accrualAccounts: Record<string, string>) => ({ description: "", lines: [on({ from: "2026-01", to: "2026-03" }, line(power.id, "90"))], accrualAccounts });

      await assert.rejects(saveOwnedJournal(owner.id, journal.id, input({ outBefore: payable.id })), JournalError, "Anzahlung case needs its account");
      await saveOwnedJournal(owner.id, journal.id, input({ outBefore: payable.id, outAfter: prepaid.id }));
      const accruals = await prisma.journal.findMany({ where: { accrualOfId: journal.id }, orderBy: { date: "asc" }, include: { lines: { where: { isClearingLine: true } } } });
      assert.deepEqual(accruals.map((item) => [item.date.toISOString().slice(0, 10), item.lines[0].bookingAccountId]),
        [["2026-01-31", payable.id], ["2026-02-28", prepaid.id], ["2026-03-31", prepaid.id]]);
      assert.equal(isJournalBalanced(await lines(journal.id)), true);

      // Paid on an ultimo: that month's share stays on the transaction journal.
      await updateOwnedTransaction(owner.id, transaction.id, form({ date: "2026-02-28", direction: "out", amount: "90" }));
      await saveOwnedJournal(owner.id, journal.id, input({ outBefore: payable.id, outAfter: prepaid.id }));
      const cash = await lines(journal.id);
      assert.deepEqual(cash.filter((item) => !item.isTransactionLine && !item.isClearingLine).map((item) => [item.bookingAccountId, item.amount.toFixed(2)]), [[power.id, "30.00"]]);
      assert.equal(await prisma.journal.count({ where: { accrualOfId: journal.id } }), 2);
      assert.equal(isJournalBalanced(cash), true);
    });

    await t.test("free journals: a receivable booked on the trip day is cleared by the salary payment", async () => {
      const receivable = await account("Forderungen gegenüber Personen und Unternehmen", "RECEIVABLES");
      const allowance = await account("Verpflegungspauschalen", "INCOME");
      const salary = await account("Gehalt", "INCOME");
      const employer = await prisma.partner.create({ data: { ownerId: owner.id, name: "Arbeitgeber", type: "LEGAL_ENTITY" } });
      const withPartner = (item: ReturnType<typeof line>) => ({ ...item, partner: { id: employer.id } });

      const trip = await createOwnedJournal(owner.id, {
        date: "2026-10-05", description: "Dienstreise", lines: [withPartner(line(receivable.id, "28")), line(allowance.id, "", "28")],
      });
      const saved = await prisma.journal.findUniqueOrThrow({ where: { id: trip.id }, include: { lines: { orderBy: { position: "asc" } } } });
      assert.equal(saved.date.toISOString().slice(0, 10), "2026-10-05");
      assert.equal(saved.transactionId, null);
      assert.deepEqual(saved.lines.map((item) => [item.bookingAccountId, item.amount.toFixed(2), item.partnerId]),
        [[receivable.id, "28.00", employer.id], [allowance.id, "-28.00", null]]);
      assert.equal(isJournalBalanced(saved.lines), true);

      // The salary transaction clears the receivable with a plain counter line.
      const bucket = await newBucket("Gehaltskonto");
      const payment = await createOwnedTransaction(owner.id, form({ bucketId: bucket.id, date: "2026-10-30", direction: "in", amount: "3028" }));
      const journal = await openTransactionJournal(owner.id, payment.id);
      await saveOwnedJournal(owner.id, journal.id, { description: "", lines: [line(salary.id, "", "3000"), withPartner(line(receivable.id, "", "28"))] });
      const open = await prisma.journalLine.aggregate({ where: { bookingAccountId: receivable.id, partnerId: employer.id }, _sum: { amount: true } });
      assert.equal(open._sum.amount?.toFixed(2), "0.00");

      // Editing moves the date; the journal has to stay balanced.
      await saveOwnedJournal(owner.id, trip.id, { date: "2026-10-06", description: "Dienstreise", lines: [withPartner(line(receivable.id, "14")), line(allowance.id, "", "14")] });
      assert.equal((await prisma.journal.findUniqueOrThrow({ where: { id: trip.id } })).date.toISOString().slice(0, 10), "2026-10-06");
      for (const input of [
        { date: "2026-10-06", description: "", lines: [line(receivable.id, "14"), line(allowance.id, "", "10")] },
        { date: "2026-10-06", description: "", lines: [line(receivable.id, "14")] },
        { date: "", description: "", lines: [line(receivable.id, "14"), line(allowance.id, "", "14")] },
        { date: "2026-02-30", description: "", lines: [line(receivable.id, "14"), line(allowance.id, "", "14")] },
        { date: "2026-10-06", description: "", lines: [on({ date: "2026-10-01" }, line(receivable.id, "14")), line(allowance.id, "", "14")] },
      ]) {
        await assert.rejects(saveOwnedJournal(owner.id, trip.id, input), JournalError, JSON.stringify(input));
        await assert.rejects(createOwnedJournal(owner.id, input), JournalError, JSON.stringify(input));
      }
      const count = await prisma.journal.count({ where: { ownerId: owner.id, transactionId: null, accrualOfId: null } });
      assert.equal(count, 1);
      await assert.rejects(saveOwnedJournal(stranger.id, trip.id, { date: "2026-10-06", description: "", lines: [line(receivable.id, "14"), line(allowance.id, "", "14")] }), JournalError);

      await deleteOwnedJournal(owner.id, trip.id);
      assert.equal(await prisma.journal.count({ where: { id: trip.id } }), 0);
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
