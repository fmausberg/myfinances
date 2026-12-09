import "dotenv/config";
import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { test } from "node:test";
import { prisma } from "../lib/prisma";
import { openTransactionJournal, saveOwnedJournal } from "../lib/journal-service";
import { counterpartyIbans, distributeCents, matchScore, shiftService, suggestJournalLines, words, type MatchSubject } from "../lib/journal-suggestions";

test("distributeCents", () => {
  assert.deepEqual(distributeCents([5000], 5000), { cents: [5000], mode: "same", remainderIndex: null });
  assert.deepEqual(distributeCents([4210], 6399), { cents: [6399], mode: "single", remainderIndex: null });
  // Annuity: same rate, the largest line (Tilgung) takes the change.
  assert.deepEqual(distributeCents([80000, 40000], 120000), { cents: [80000, 40000], mode: "same", remainderIndex: null });
  assert.deepEqual(distributeCents([80000, 40000], 121500), { cents: [81500, 40000], mode: "remainder", remainderIndex: 0 });
  // A large change scales all lines.
  const scaled = distributeCents([8000, 2000], 5000);
  assert.equal(scaled.mode, "proportional");
  assert.deepEqual(scaled.cents, [4000, 1000]);
  const rounded = distributeCents([3333, 3333, 3334], 5001);
  assert.equal(rounded.cents.reduce((a, b) => a + b, 0), 5001);
});

test("words, IBANs and service shift", () => {
  assert.deepEqual(words("REWE Markt GmbH//Berlin/DE"), ["rewe", "berlin"]);
  assert.deepEqual(words("Müller Drogerie 1234"), ["mueller", "drogerie"]);
  assert.deepEqual(counterpartyIbans({ "Auftragskonto": "DE02120300000000202051", "IBAN Zahlungsempfänger": "DE89 3704 0044 0532 0130 00", Betrag: "1" }), ["DE89370400440532013000"]);
  const from = new Date("2026-10-01T00:00:00Z");
  const to = new Date("2026-11-03T00:00:00Z");
  assert.deepEqual(shiftService({ date: "2026-09-30" }, from, to), { date: "2026-11-02" });
  assert.deepEqual(shiftService({ from: "2026-11", to: "2027-10" }, from, to), { from: "2026-12", to: "2027-11" });
  assert.equal(shiftService(null, from, to), null);
});

test("matchScore", () => {
  const base: MatchSubject = {
    bucketId: "b", amountCents: -4210, occurredAt: new Date("2026-11-20T00:00:00Z"), counterpartyId: null, counterpartyName: "REWE Markt GmbH",
    description: "Kartenzahlung", reference: null, importData: null,
  };
  assert.ok(matchScore(base, { ...base, amountCents: -1999, counterpartyName: "REWE SAGT DANKE" }) > 0);
  assert.equal(matchScore(base, { ...base, amountCents: 1999 }), 0, "different direction");
  assert.equal(matchScore(base, { ...base, counterpartyName: "Aral Tankstelle", description: "Tanken", amountCents: -5000 }), 0, "unrelated");
  // Standing order without name: same amount on about the same day of month.
  const rent = { ...base, counterpartyName: null, description: null, amountCents: -95000, occurredAt: new Date("2026-11-01T00:00:00Z") };
  assert.ok(matchScore(rent, { ...rent, occurredAt: new Date("2026-10-02T00:00:00Z") }) > 0);
  assert.equal(matchScore(rent, { ...rent, occurredAt: new Date("2026-10-15T00:00:00Z") }), 0);
  // Same partner beats a mere name match.
  const partner = { ...base, counterpartyId: "p" };
  assert.ok(matchScore(partner, { ...partner, counterpartyName: "Something else" }) > matchScore(base, { ...base, counterpartyName: "REWE City" }));
});

test("suggestJournalLines", async (t) => {
  const suffix = randomUUID();
  const owner = await prisma.user.create({ data: { name: "Suggestion test", email: `suggest-${suffix}@example.com` } });
  try {
    const account = (name: string, type: "EXPENSES" | "LIQUID_ASSETS" | "LIABILITIES") => prisma.bookingAccount.create({ data: { name, type, ownerId: owner.id } });
    const giroAccount = await account("Giro", "LIQUID_ASSETS");
    const bucket = await prisma.bucket.create({ data: { name: "Giro", ownerId: owner.id, bookingAccountId: giroAccount.id } });
    const food = await account("Lebensmittel", "EXPENSES");
    const household = await account("Haushalt", "EXPENSES");
    const loan = await account("Immobilienkredit", "LIABILITIES");
    const interest = await account("Zinsen Immobilienkredit", "EXPENSES");
    const bank = await prisma.partner.create({ data: { name: "Sparkasse", type: "LEGAL_ENTITY", ownerId: owner.id } });

    // Like imported rows: the bank's counterparty name without a partner.
    const spend = (day: string, amount: string, counterpartyName: string) => prisma.transaction.create({
      data: { bucketId: bucket.id, occurredAt: new Date(day + "T00:00:00Z"), amount: "-" + amount, counterpartyName, source: "FILE_IMPORT" },
    });
    async function book(transactionId: string, lines: { accountId: string; debit: string }[]) {
      const journal = await openTransactionJournal(owner.id, transactionId);
      await saveOwnedJournal(owner.id, journal.id, { description: "", lines: lines.map((line) => ({ ...line, credit: "", description: "" })) });
      return journal;
    }

    await t.test("a supermarket purchase follows the earlier purchase", async () => {
      const earlier = await spend("2026-10-05", "42.10", "REWE Markt GmbH");
      await book(earlier.id, [{ accountId: food.id, debit: "42.10" }]);
      const other = await spend("2026-10-06", "42.10", "IKEA");
      await book(other.id, [{ accountId: household.id, debit: "42.10" }]);
      const next = await spend("2026-11-07", "63.99", "REWE SAGT DANKE");
      const [first, ...rest] = await suggestJournalLines(owner.id, next.id);
      assert.ok(first);
      assert.equal(first.amountMode, "single");
      assert.deepEqual(first.lines.map((line) => [line.accountId, line.amount]), [[food.id, "63.99"]]);
      assert.ok(rest.every((suggestion) => suggestion.lines[0].accountId !== food.id));
    });

    await t.test("a loan rate is split like last month, the Tilgung takes the difference", async () => {
      const october = await spend("2026-10-30", "1200.00", "Sparkasse Darlehen");
      await prisma.transaction.update({ where: { id: october.id }, data: { counterpartyId: bank.id } });
      await book(october.id, [{ accountId: loan.id, debit: "800,00" }, { accountId: interest.id, debit: "400,00" }]);
      const november = await spend("2026-11-30", "1215.00", "Sparkasse Darlehen");
      await prisma.transaction.update({ where: { id: november.id }, data: { counterpartyId: bank.id } });
      const [first] = await suggestJournalLines(owner.id, november.id);
      assert.equal(first.amountMode, "remainder");
      assert.equal(first.remainderAccountId, loan.id);
      assert.deepEqual(first.lines.map((line) => [line.accountId, line.amount]), [[loan.id, "815.00"], [interest.id, "400.00"]]);
    });

    await t.test("unknown counterparties and other users get no suggestion", async () => {
      const unknown = await spend("2026-11-11", "17.00", "Kino am Markt");
      assert.deepEqual(await suggestJournalLines(owner.id, unknown.id), []);
      const stranger = await prisma.user.create({ data: { name: "Other", email: `suggest-other-${suffix}@example.com` } });
      try {
        const november = await prisma.transaction.findFirstOrThrow({ where: { bucketId: bucket.id, counterpartyName: "REWE SAGT DANKE" } });
        assert.deepEqual(await suggestJournalLines(stranger.id, november.id), []);
      } finally {
        await prisma.user.delete({ where: { id: stranger.id } });
      }
    });
  } finally {
    await prisma.journal.deleteMany({ where: { ownerId: owner.id } });
    await prisma.transaction.deleteMany({ where: { bucket: { ownerId: owner.id } } });
    await prisma.bucket.deleteMany({ where: { ownerId: owner.id } });
    await prisma.partner.deleteMany({ where: { ownerId: owner.id } });
    await prisma.bookingAccount.deleteMany({ where: { ownerId: owner.id } });
    await prisma.user.delete({ where: { id: owner.id } });
  }
});
