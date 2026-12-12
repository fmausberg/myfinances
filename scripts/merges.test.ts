import "dotenv/config";
import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { test } from "node:test";
import { prisma } from "../lib/prisma";
import { detectHeaderRow, parseCsv, suggestMapping } from "../lib/csv-import";
import { createOwnedTransaction } from "../lib/transaction-service";
import { openTransactionJournal, saveOwnedJournal } from "../lib/journal-service";
import { createOwnedImport, deleteOwnedImport, executeOwnedImport, previewOwnedImportMatches } from "../lib/transaction-import-service";
import { MergeError, findMergeCandidates, mergeOwnedTransactions } from "../lib/transaction-merge";

function form(values: Record<string, string>) {
  const data = new FormData();
  for (const [key, value] of Object.entries(values)) data.set(key, value);
  return data;
}

function upload(bucketId: string, content: string) {
  const data = new FormData();
  data.set("bucketId", bucketId);
  data.set("file", new File([content], "umsaetze.csv", { type: "text/csv" }));
  return data;
}

const csv = (...rows: string[]) => ["Buchungstag;Empfänger;Verwendungszweck;Betrag;Transaktions-ID", ...rows].join("\n");
const mappingOf = (content: string) => {
  const rows = parseCsv(content, ";");
  return suggestMapping(rows, detectHeaderRow(rows), ";");
};
const line = (accountId: string, debit = "", credit = "") => ({ accountId, debit, credit, description: "" });

test("Abgleich: manual bookings merged with imported bank rows", async (t) => {
  const suffix = randomUUID();
  const userIds: string[] = [];
  try {
    const owner = await prisma.user.create({ data: { name: "Merge test", email: `merge-${suffix}@example.com` } });
    const stranger = await prisma.user.create({ data: { name: "Other", email: `merge-other-${suffix}@example.com` } });
    userIds.push(owner.id, stranger.id);
    const account = (name: string, type: "EXPENSES" | "LIQUID_ASSETS" | "RECEIVABLES") =>
      prisma.bookingAccount.create({ data: { name, type, ownerId: owner.id } });
    async function newBucket(name: string) {
      const bookingAccount = await account(name, "LIQUID_ASSETS");
      return prisma.bucket.create({ data: { name, ownerId: owner.id, bookingAccountId: bookingAccount.id } });
    }
    const restaurant = await account("Restaurant", "EXPENSES");
    const receivable = await account("Forderungen", "RECEIVABLES");
    const manual = (bucketId: string, date: string, amount: string, description = "") =>
      createOwnedTransaction(owner.id, form({ bucketId, date, direction: "out", amount, description }));

    await t.test("import suggests the unique match, merges it and keeps journal and description", async () => {
      const bucket = await newBucket("Giro");
      const dinner = await manual(bucket.id, "2026-04-01", "500", "Essen mit Freunden");
      const journal = await openTransactionJournal(owner.id, dinner.id);
      await saveOwnedJournal(owner.id, journal.id, { description: "Restaurant", lines: [line(restaurant.id, "100"), line(receivable.id, "400")] });
      const content = csv("03.04.2026;Trattoria;KARTENZAHLUNG 123;-500,00;B1", "04.04.2026;REWE;Einkauf;-20,00;B2");
      const record = await createOwnedImport(owner.id, upload(bucket.id, content));
      const mapping = mappingOf(content);

      await assert.rejects(previewOwnedImportMatches(stranger.id, record.id, mapping), /nicht gefunden/);
      const matches = await previewOwnedImportMatches(owner.id, record.id, mapping);
      assert.equal(matches.length, 1);
      assert.equal(matches[0].suggested, dinner.id);
      assert.equal(matches[0].candidates[0].hasJournal, true);

      await assert.rejects(executeOwnedImport(owner.id, record.id, mapping, [{ line: 3, transactionId: dinner.id }]), /passt nicht/);
      const result = await executeOwnedImport(owner.id, record.id, mapping, [{ line: matches[0].line, transactionId: dinner.id }]);
      assert.deepEqual([result.importedCount, result.mergedCount], [1, 1]);

      const merged = await prisma.transaction.findUniqueOrThrow({ where: { id: dinner.id }, include: { journal: true } });
      assert.equal(merged.source, "FILE_IMPORT");
      assert.equal(merged.externalId, "B1");
      assert.equal(merged.importId, record.id);
      assert.equal(merged.occurredAt.toISOString(), "2026-04-03T00:00:00.000Z", "the bank's date wins");
      assert.equal(merged.description, "Essen mit Freunden", "the own description wins");
      assert.equal(merged.counterpartyName, "Trattoria");
      assert.ok(merged.mergedAt);
      assert.equal(merged.journal?.id, journal.id, "the journal stays");
      assert.equal(merged.journal?.date.toISOString(), "2026-04-03T00:00:00.000Z", "the journal follows the bank's date");
      assert.equal(await prisma.transaction.count({ where: { bucketId: bucket.id } }), 2, "no duplicate");

      const again = await createOwnedImport(owner.id, upload(bucket.id, content));
      const second = await executeOwnedImport(owner.id, again.id, mapping);
      assert.deepEqual([second.importedCount, second.duplicateCount], [0, 2], "the merged row is recognized on re-import");
      await deleteOwnedImport(owner.id, again.id);

      // Undoing the import turns the merged booking back into the manual one.
      {
        assert.equal(await deleteOwnedImport(owner.id, record.id), 1, "only the new row is deleted");
        const restored = await prisma.transaction.findUniqueOrThrow({ where: { id: dinner.id }, include: { journal: { include: { lines: true } } } });
        assert.equal(restored.source, "MANUAL");
        assert.equal(restored.externalId, null);
        assert.equal(restored.mergedAt, null);
        assert.equal(restored.occurredAt.toISOString(), "2026-04-01T00:00:00.000Z");
        assert.equal(restored.counterpartyName, null);
        assert.equal(restored.journal?.id, journal.id);
        assert.equal(restored.journal?.date.toISOString(), "2026-04-01T00:00:00.000Z");
        assert.equal(restored.journal?.lines.length, 3);
      }
    });

    await t.test("ambiguous and distant bookings are not preselected", async () => {
      const bucket = await newBucket("Giro 2");
      await manual(bucket.id, "2026-04-01", "10");
      await manual(bucket.id, "2026-04-02", "10");
      await manual(bucket.id, "2026-03-20", "30");
      const content = csv("02.04.2026;A;x;-10,00;C1", "01.04.2026;B;y;-30,00;C2");
      const record = await createOwnedImport(owner.id, upload(bucket.id, content));
      const matches = await previewOwnedImportMatches(owner.id, record.id, mappingOf(content));
      assert.equal(matches.length, 1, "30 € is 12 days away");
      assert.equal(matches[0].candidates.length, 2);
      assert.equal(matches[0].suggested, null);
      assert.equal(matches[0].candidates[0].occurredAt, "2026-04-02T00:00:00.000Z", "closest first");
      await assert.rejects(executeOwnedImport(owner.id, record.id, mappingOf(content), [
        { line: matches[0].line, transactionId: matches[0].candidates[0].id },
        { line: matches[0].line, transactionId: matches[0].candidates[1].id },
      ]), /nur mit einer Zeile/);
      const result = await executeOwnedImport(owner.id, record.id, mappingOf(content));
      assert.deepEqual([result.importedCount, result.mergedCount], [2, 0], "without a choice everything is created");
    });

    await t.test("manual merge on the detail page, with the journal to keep", async () => {
      const bucket = await newBucket("PayPal");
      const content = csv("05.04.2026;Kino;Tickets;-24,00;P1", "06.04.2026;Bahn;Ticket;-15,00;P2");
      const record = await createOwnedImport(owner.id, upload(bucket.id, content));
      await executeOwnedImport(owner.id, record.id, mappingOf(content));
      const [kino, bahn] = await prisma.transaction.findMany({ where: { importId: record.id }, orderBy: { occurredAt: "asc" } });

      const ticket = await manual(bucket.id, "2026-04-04", "24", "Kino mit Anna");
      const candidates = await findMergeCandidates(owner.id, ticket.id);
      assert.deepEqual(candidates.map((item) => [item.id, item.sameAmount]), [[kino.id, true], [bahn.id, false]]);
      assert.deepEqual(await findMergeCandidates(stranger.id, ticket.id), []);
      await assert.rejects(mergeOwnedTransactions(stranger.id, ticket.id, kino.id), MergeError);

      const manualJournal = await openTransactionJournal(owner.id, ticket.id);
      const bankJournal = await openTransactionJournal(owner.id, kino.id);
      await saveOwnedJournal(owner.id, bankJournal.id, { description: "Kino", lines: [line(restaurant.id, "24")] });
      await assert.rejects(mergeOwnedTransactions(owner.id, kino.id, ticket.id), /welcher erhalten bleibt/);
      await mergeOwnedTransactions(owner.id, kino.id, ticket.id, "bank");

      assert.equal(await prisma.transaction.findUnique({ where: { id: kino.id } }), null, "the imported row is gone");
      assert.equal(await prisma.journal.findUnique({ where: { id: manualJournal.id } }), null, "the other journal is deleted");
      const merged = await prisma.transaction.findUniqueOrThrow({ where: { id: ticket.id }, include: { journal: true } });
      assert.equal(merged.journal?.id, bankJournal.id, "the chosen journal moved over");
      assert.equal(merged.externalId, "P1");
      assert.equal(merged.importId, record.id);
      assert.equal(merged.description, "Kino mit Anna");
      assert.equal(merged.occurredAt.toISOString(), "2026-04-05T00:00:00.000Z");
      await assert.rejects(mergeOwnedTransactions(owner.id, ticket.id, bahn.id), /noch nicht abgeglichen/);

      const far = await manual(bucket.id, "2026-04-20", "15");
      await assert.rejects(mergeOwnedTransactions(owner.id, far.id, bahn.id), /mehr als 5 Tage/);
      const twoManual = await manual(bucket.id, "2026-04-20", "15");
      await assert.rejects(mergeOwnedTransactions(owner.id, far.id, twoManual.id), /einer manuellen und einer importierten/);

      // An amount that differs is allowed; the bank's amount wins and the journal is left open.
      const bus = await manual(bucket.id, "2026-04-07", "14", "Bus");
      const busJournal = await openTransactionJournal(owner.id, bus.id);
      await saveOwnedJournal(owner.id, busJournal.id, { description: "", lines: [line(restaurant.id, "14")] });
      await mergeOwnedTransactions(owner.id, bus.id, bahn.id);
      const busLine = await prisma.journalLine.findFirstOrThrow({ where: { journalId: busJournal.id, isTransactionLine: true } });
      assert.equal(busLine.amount.toFixed(2), "-15.00");

      assert.equal(await deleteOwnedImport(owner.id, record.id), 0, "both rows were merged, nothing to delete");
      const back = await prisma.transaction.findUniqueOrThrow({ where: { id: bus.id }, include: { journal: true } });
      assert.equal(back.source, "MANUAL");
      assert.equal(back.amount.toFixed(2), "-14.00");
      assert.equal(back.journal?.id, busJournal.id);
    });
  } finally {
    const buckets = await prisma.bucket.findMany({ where: { ownerId: { in: userIds } }, select: { id: true } });
    const bucketIds = buckets.map((item) => item.id);
    await prisma.journal.deleteMany({ where: { ownerId: { in: userIds } } });
    await prisma.transaction.deleteMany({ where: { bucketId: { in: bucketIds } } });
    await prisma.transactionImport.deleteMany({ where: { ownerId: { in: userIds } } });
    await prisma.bucket.deleteMany({ where: { ownerId: { in: userIds } } });
    await prisma.bookingAccount.deleteMany({ where: { ownerId: { in: userIds } } });
    await prisma.user.deleteMany({ where: { id: { in: userIds } } });
    await prisma.$disconnect();
  }
});
