import "dotenv/config";
import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { test } from "node:test";
import { prisma } from "../lib/prisma";
import { createOwnedTransaction } from "../lib/transaction-service";
import { JournalError, createOwnedJournal, openTransactionJournal, saveOwnedJournal } from "../lib/journal-service";
import { collectEditorLines, isJournalBalanced, storedSplitSelect } from "../lib/journal";
import { computeSplit, parseWeight } from "../lib/split";
import { loadPartnerBalances, loadPartnerStatement } from "../lib/partner-statement";

const iso = (day: number) => new Date(Date.UTC(2026, 10, day)).toISOString().slice(0, 10);
const weight = (raw: string) => parseWeight(raw)!;

function form(values: Record<string, string>) {
  const data = new FormData();
  for (const [key, value] of Object.entries(values)) data.set(key, value);
  return data;
}

test("computeSplit", async (t) => {
  await t.test("equal shares: the owner takes the first leftover cent, further cents go to random partners", () => {
    const three = computeSplit(-10000, "EQUAL", [{ owner: true, value: null }, { owner: false, value: null }, { owner: false, value: null }], 1);
    assert.deepEqual(three, { cents: [-3334, -3333, -3333] });

    // 10,00 € on 7 people: 1,42 each, 6 cents left: one to the owner, five to five of the six partners.
    const people = [{ owner: true, value: null }, ...Array.from({ length: 6 }, () => ({ owner: false, value: null }))];
    const seven = computeSplit(1000, "EQUAL", people, 42);
    assert.ok("cents" in seven);
    assert.equal(seven.cents.reduce((sum, cents) => sum + cents, 0), 1000);
    assert.equal(seven.cents[0], 143);
    assert.equal(seven.cents.slice(1).filter((cents) => cents === 143).length, 5);
    // Same seed, same result; another seed may pick other partners but keeps the owner's cent.
    assert.deepEqual(computeSplit(1000, "EQUAL", people, 42), seven);
    const other = computeSplit(1000, "EQUAL", people, 7);
    assert.ok("cents" in other && other.cents[0] === 143);
  });

  await t.test("without the owner all leftover cents are random", () => {
    const result = computeSplit(100, "EQUAL", [{ owner: false, value: null }, { owner: false, value: null }, { owner: false, value: null }], 3);
    assert.ok("cents" in result);
    assert.deepEqual([...result.cents].sort(), [33, 33, 34]);
  });

  await t.test("amounts: the owner takes the rest", () => {
    assert.deepEqual(computeSplit(10000, "AMOUNT", [{ owner: true, value: null }, { owner: false, value: BigInt(3000) }, { owner: false, value: BigInt(4500) }], 1), { cents: [2500, 3000, 4500] });
    assert.ok("error" in computeSplit(10000, "AMOUNT", [{ owner: true, value: null }, { owner: false, value: BigInt(10001) }], 1));
    assert.ok("error" in computeSplit(10000, "AMOUNT", [{ owner: false, value: BigInt(3000) }], 1));
  });

  await t.test("shares and percent", () => {
    // Two nights against three: 100 € -> 40 + 60.
    assert.deepEqual(computeSplit(10000, "SHARES", [{ owner: true, value: weight("2") }, { owner: false, value: weight("3") }], 1), { cents: [4000, 6000] });
    assert.deepEqual(computeSplit(10000, "PERCENT", [{ owner: true, value: weight("12,5") }, { owner: false, value: weight("87,5") }], 1), { cents: [1250, 8750] });
    assert.ok("error" in computeSplit(10000, "PERCENT", [{ owner: true, value: weight("50") }, { owner: false, value: weight("40") }], 1));
    assert.ok("error" in computeSplit(10000, "SHARES", [{ owner: true, value: weight("0") }, { owner: false, value: weight("0") }], 1));
  });
});

test("Splits", async (t) => {
  const suffix = randomUUID();
  const userIds: string[] = [];
  try {
    const owner = await prisma.user.create({ data: { name: "Split test", email: `split-${suffix}@example.com` } });
    userIds.push(owner.id);
    const account = (name: string, type: "EXPENSES" | "INCOME" | "LIQUID_ASSETS" | "RECEIVABLES" | "LIABILITIES" | "PREPAYMENTS") =>
      prisma.bookingAccount.create({ data: { name, type, ownerId: owner.id } });
    const giroAccount = await account("Giro", "LIQUID_ASSETS");
    const bucket = await prisma.bucket.create({ data: { name: "Giro", ownerId: owner.id, bookingAccountId: giroAccount.id } });
    const restaurant = await account("Restaurant", "EXPENSES");
    const lodging = await account("Unterkunft", "EXPENSES");
    const receivable = await account("Forderungen gegenüber Personen", "RECEIVABLES");
    const liability = await account("Verbindlichkeiten gegenüber Personen", "LIABILITIES");
    const prepaid = await account("Geleistete Anzahlungen", "PREPAYMENTS");
    const anna = await prisma.partner.create({ data: { ownerId: owner.id, name: "Anna", type: "NATURAL_PERSON" } });
    const ben = await prisma.partner.create({ data: { ownerId: owner.id, name: "Ben", type: "NATURAL_PERSON" } });
    const trip = await prisma.project.create({ data: { ownerId: owner.id, name: "Kroatien" } });

    const spend = (amount: string, day = 12, counterpartyId?: string) =>
      createOwnedTransaction(owner.id, form({ bucketId: bucket.id, date: iso(day), direction: "out", amount, ...(counterpartyId ? { counterpartyId } : {}) }));
    const receive = (amount: string, day: number) => createOwnedTransaction(owner.id, form({ bucketId: bucket.id, date: iso(day), direction: "in", amount }));
    const counterLines = (journalId: string) => prisma.journalLine.findMany({ where: { journalId, isTransactionLine: false }, orderBy: [{ position: "asc" }, { number: "asc" }] });
    const equalSplit = (partners: object[], seed = 5) => ({
      mode: "EQUAL", shareAccountId: receivable.id, seed, shares: [{ owner: true }, ...partners.map((partner) => ({ partner }))],
    });

    await t.test("an expense split equally becomes the own share plus one receivable per partner with purpose and project", async () => {
      const journal = await openTransactionJournal(owner.id, (await spend("100")).id);
      const partners = [{ id: anna.id }, { id: ben.id }, ...Array.from({ length: 7 }, (_, index) => ({ name: `Freund ${index + 1} ${suffix}`, type: "NATURAL_PERSON" }))];
      await saveOwnedJournal(owner.id, journal.id, {
        description: "Abendessen",
        lines: [{ accountId: restaurant.id, debit: "100", credit: "", description: "Pizza", projectId: trip.id, split: equalSplit(partners) }],
      });
      const lines = await counterLines(journal.id);
      assert.equal(lines.length, 10);
      const [own, ...shares] = lines;
      assert.equal(own.bookingAccountId, restaurant.id);
      assert.equal(own.amount.toFixed(2), "10.00");
      assert.equal(own.purposeAccountId, null);
      for (const share of shares) {
        assert.equal(share.bookingAccountId, receivable.id);
        assert.equal(share.amount.toFixed(2), "10.00");
        assert.equal(share.purposeAccountId, restaurant.id);
        assert.equal(share.projectId, trip.id);
        assert.equal(share.description, "Pizza");
        assert.ok(share.partnerId);
      }
      assert.equal(new Set(lines.map((line) => line.splitId)).size, 1);
      assert.equal(await prisma.partner.count({ where: { ownerId: owner.id, name: { startsWith: "Freund" } } }), 7);
      assert.equal(isJournalBalanced(await prisma.journalLine.findMany({ where: { journalId: journal.id } })), true);

      // The editor gets one line back, with its split.
      const splits = await prisma.journalSplit.findMany({ where: { journalId: journal.id }, select: storedSplitSelect });
      const editor = collectEditorLines(lines.map((line) => ({ line, day: null })), splits);
      assert.equal(editor.length, 1);
      assert.equal(editor[0].amount, "100.00");
      assert.equal(editor[0].accountId, restaurant.id);
      assert.equal(editor[0].projectId, trip.id);
      assert.equal(editor[0].split?.shares.length, 10);
      assert.equal(editor[0].split?.shares[0].partnerId, null);
    });

    await t.test("leftover cents stay put when the journal is saved again", async () => {
      const journal = await openTransactionJournal(owner.id, (await spend("10")).id);
      const partners = [{ id: anna.id }, { id: ben.id }];
      const input = { description: "", lines: [{ accountId: restaurant.id, debit: "10", credit: "", description: "", split: equalSplit(partners, 99) }] };
      await saveOwnedJournal(owner.id, journal.id, input);
      const first = (await counterLines(journal.id)).map((line) => `${line.partnerId}:${line.amount.toFixed(2)}`);
      assert.deepEqual(first.map((item) => item.split(":")[1]).sort(), ["3.33", "3.33", "3.34"]);
      assert.equal(first[0], "null:3.34"); // the owner's line
      await saveOwnedJournal(owner.id, journal.id, input);
      assert.deepEqual((await counterLines(journal.id)).map((line) => `${line.partnerId}:${line.amount.toFixed(2)}`), first);
      assert.equal(await prisma.journalSplit.count({ where: { journalId: journal.id } }), 1);
    });

    await t.test("only the own share is accrued; partner shares stay on the payment day and keep the Leistungsdatum on the split", async () => {
      const journal = await openTransactionJournal(owner.id, (await spend("1000", 15)).id);
      await saveOwnedJournal(owner.id, journal.id, {
        description: "Ferienwohnung",
        lines: [{ accountId: lodging.id, debit: "1000", credit: "", description: "", projectId: trip.id, service: { date: iso(28) }, split: equalSplit([{ id: anna.id }, { id: ben.id }, { name: `Chris ${suffix}`, type: "NATURAL_PERSON" }]) }],
        accrualAccounts: { outAfter: prepaid.id },
      });
      const direct = await counterLines(journal.id);
      assert.deepEqual(direct.filter((line) => line.bookingAccountId === receivable.id).map((line) => line.amount.toFixed(2)), ["250.00", "250.00", "250.00"]);
      assert.equal(direct.some((line) => line.bookingAccountId === lodging.id), false);
      const clearing = direct.find((line) => line.isClearingLine)!;
      assert.equal(clearing.bookingAccountId, prepaid.id);
      assert.equal(clearing.amount.toFixed(2), "250.00");
      const accrual = await prisma.journal.findFirstOrThrow({ where: { accrualOfId: journal.id }, include: { lines: true } });
      assert.equal(accrual.date.toISOString().slice(0, 10), iso(28));
      assert.equal(accrual.lines.find((line) => line.bookingAccountId === lodging.id)?.amount.toFixed(2), "250.00");
      const split = await prisma.journalSplit.findFirstOrThrow({ where: { journalId: journal.id } });
      assert.equal(split.serviceDate?.toISOString().slice(0, 10), iso(28));

      const all = [
        ...direct.filter((line) => !line.isClearingLine).map((line) => ({ line, day: null })),
        ...accrual.lines.filter((line) => !line.isClearingLine).map((line) => ({ line, day: iso(28) })),
      ];
      const editor = collectEditorLines(all, await prisma.journalSplit.findMany({ where: { journalId: journal.id }, select: storedSplitSelect }));
      assert.equal(editor.length, 1);
      assert.deepEqual(editor[0].service, { date: iso(28) });
      assert.equal(editor[0].amount, "1000.00");
    });

    await t.test("purpose is kept on receivable and liability lines only", async () => {
      const free = await createOwnedJournal(owner.id, {
        date: iso(13), description: "Anna hat für mich bezahlt",
        lines: [
          { accountId: restaurant.id, debit: "20", credit: "", description: "", purposeAccountId: lodging.id },
          { accountId: liability.id, debit: "", credit: "20", description: "", partner: { id: anna.id }, purposeAccountId: restaurant.id, projectId: trip.id },
        ],
      });
      const lines = await counterLines(free.id);
      assert.deepEqual(lines.map((line) => line.purposeAccountId), [null, restaurant.id]);
      await assert.rejects(createOwnedJournal(owner.id, {
        date: iso(13), description: "",
        lines: [{ accountId: restaurant.id, debit: "5", credit: "" }, { accountId: receivable.id, debit: "", credit: "5", purposeAccountId: giroAccount.id }],
      }), JournalError);
    });

    await t.test("invalid splits are rejected", async () => {
      const journal = await openTransactionJournal(owner.id, (await spend("30")).id);
      const save = (split: object, accountId = restaurant.id) =>
        saveOwnedJournal(owner.id, journal.id, { description: "", lines: [{ accountId, debit: "30", credit: "", description: "", split }] });
      await assert.rejects(save(equalSplit([{ id: anna.id }]), receivable.id), JournalError); // only on income and expenses
      await assert.rejects(save({ ...equalSplit([{ id: anna.id }]), shareAccountId: lodging.id }), JournalError);
      await assert.rejects(save(equalSplit([{ id: anna.id }, { id: anna.id }])), JournalError);
      await assert.rejects(save({ mode: "EQUAL", shareAccountId: receivable.id, seed: 1, shares: [{ owner: true }] }), JournalError);
      await assert.rejects(save({ mode: "PERCENT", shareAccountId: receivable.id, seed: 1, shares: [{ owner: true, value: "50" }, { partner: { id: anna.id }, value: "40" }] }), JournalError);
      await assert.rejects(save({ mode: "AMOUNT", shareAccountId: receivable.id, seed: 1, shares: [{ owner: true }, { partner: { id: anna.id }, value: "31" }] }), JournalError);
      await save({ mode: "AMOUNT", shareAccountId: receivable.id, seed: 1, shares: [{ owner: true }, { partner: { id: anna.id }, value: "12,50" }] });
      assert.deepEqual((await counterLines(journal.id)).map((line) => line.amount.toFixed(2)), ["17.50", "12.50"]);
    });

    await t.test("statement and balances: what the partner owes, by purpose and project", async () => {
      // Anna pays 50 back; the counterparty of the transaction makes the receivable line hers.
      const payment = await receive("50", 20);
      await prisma.transaction.update({ where: { id: payment.id }, data: { counterpartyId: anna.id } });
      const journal = await openTransactionJournal(owner.id, payment.id);
      await saveOwnedJournal(owner.id, journal.id, { description: "", lines: [{ accountId: receivable.id, debit: "", credit: "50", description: "" }] });

      // Restaurant 10 + 3,33 or 3,34 + 250 Unterkunft + 12,50 − 20 (she paid for me) − 50 (payment).
      const statement = await loadPartnerStatement(owner.id, anna.id, undefined);
      assert.ok(statement);
      const restaurantShare = statement.items.filter((item) => item.purpose === "Restaurant").reduce((sum, item) => sum + item.cents, 0);
      assert.ok([2583, 2584].includes(restaurantShare + 2000), String(restaurantShare)); // 10 + 3,33/3,34 + 12,50 − 20
      assert.equal(statement.balance, restaurantShare + 25000 - 5000);
      const byPurpose = new Map(statement.purposes.map((group) => [group.label, group]));
      assert.equal(byPurpose.get("Unterkunft")?.net, 25000);
      assert.equal(byPurpose.get("Restaurant")?.credited, 2000);
      assert.equal(byPurpose.get("Zahlungen und Sonstiges")?.net, -5000);
      assert.equal(statement.purposes.at(-1)?.id, null);
      assert.ok(statement.items.find((item) => item.purpose === "Unterkunft")?.split?.people === 4);

      // Within the project the payment (no project) is left out, the overall balance is kept.
      const inTrip = await loadPartnerStatement(owner.id, anna.id, trip.id);
      assert.ok(inTrip);
      assert.equal(inTrip.balance, 1000 + 25000 - 2000);
      assert.equal(inTrip.overallBalance, statement.balance);

      const balances = await loadPartnerBalances(owner.id);
      assert.equal(balances.get(anna.id)?.cents, statement.balance);
      assert.equal(await loadPartnerStatement(owner.id, randomUUID(), undefined), null);
    });

    await t.test("a partner taking part in a split cannot be deleted directly", async () => {
      await assert.rejects(prisma.partner.delete({ where: { id: ben.id } }));
    });
  } finally {
    const buckets = await prisma.bucket.findMany({ where: { ownerId: { in: userIds } }, select: { id: true } });
    const bucketIds = buckets.map((item) => item.id);
    await prisma.journal.deleteMany({ where: { ownerId: { in: userIds } } });
    await prisma.transaction.deleteMany({ where: { bucketId: { in: bucketIds } } });
    await prisma.bucket.deleteMany({ where: { ownerId: { in: userIds } } });
    await prisma.project.deleteMany({ where: { ownerId: { in: userIds } } });
    await prisma.bookingAccount.deleteMany({ where: { ownerId: { in: userIds } } });
    await prisma.user.deleteMany({ where: { id: { in: userIds } } });
    await prisma.$disconnect();
  }
});
