import "dotenv/config";
import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { test } from "node:test";
import { prisma } from "../lib/prisma";
import { createOwnedJournal } from "../lib/journal-service";
import { toCents } from "../lib/journal";
import { loadProjectSettlement, settlementLines } from "../lib/project-settlement";

const amount = (cents: number) => (Math.abs(cents) / 100).toFixed(2);

test("Project settlement", async (t) => {
  const userIds: string[] = [];
  try {
    const owner = await prisma.user.create({ data: { name: "Settlement test", email: `settlement-${randomUUID()}@example.com` } });
    userIds.push(owner.id);
    const account = (name: string, type: "RECEIVABLES" | "LIABILITIES" | "EXPENSES" | "LIQUID_ASSETS") => prisma.bookingAccount.create({ data: { name, type, ownerId: owner.id } });
    const receivable = await account("Forderungen gegenüber Personen", "RECEIVABLES");
    const liability = await account("Verbindlichkeiten gegenüber Personen", "LIABILITIES");
    const received = await account("Erhaltene Anzahlungen", "LIABILITIES");
    const lodging = await account("Unterkunft", "EXPENSES");
    const cash = await account("Kasse", "LIQUID_ASSETS");
    const anna = await prisma.partner.create({ data: { name: "Anna", type: "NATURAL_PERSON", ownerId: owner.id } });
    const ben = await prisma.partner.create({ data: { name: "Ben", type: "NATURAL_PERSON", ownerId: owner.id } });
    const carla = await prisma.partner.create({ data: { name: "Carla", type: "NATURAL_PERSON", ownerId: owner.id } });
    const weekend = await prisma.project.create({ data: { name: "Wochenende", ownerId: owner.id, participants: { create: [{ partnerId: carla.id }] } } });

    type Line = { accountId: string; debit?: string; credit?: string; partnerId?: string; projectId?: string | null };
    const book = (date: string, description: string, lines: Line[]) => createOwnedJournal(owner.id, {
      date, description,
      lines: lines.map(({ partnerId, projectId = weekend.id, ...line }) => ({ debit: "", credit: "", description: "", partner: partnerId ? { id: partnerId } : null, projectId, ...line })),
    });

    // Anmeldung: receivable for the deposit against received prepayments.
    for (const partner of [anna, ben]) {
      await book("2026-11-01", "Anmeldung", [
        { accountId: receivable.id, debit: "100", partnerId: partner.id },
        { accountId: received.id, credit: "100", partnerId: partner.id },
      ]);
    }
    // Ben paid the house for all three; Anna's and Ben's thirds are charged to them.
    await book("2026-11-20", "Ferienhaus", [
      { accountId: lodging.id, debit: "360" },
      { accountId: liability.id, credit: "360", partnerId: ben.id },
      { accountId: receivable.id, debit: "120", partnerId: anna.id },
      { accountId: receivable.id, debit: "120", partnerId: ben.id },
      { accountId: lodging.id, credit: "240" },
    ]);
    // Anna's deposit arrives in cash, without the project.
    await book("2026-11-05", "Anzahlung Anna", [
      { accountId: cash.id, debit: "100", projectId: null },
      { accountId: receivable.id, credit: "100", partnerId: anna.id, projectId: null },
    ]);

    await t.test("settlementLines nets each partner to one account", () => {
      const result = settlementLines([
        { partnerId: "a", accountId: "R", projectId: "p", cents: 300 },
        { partnerId: "a", accountId: "L", projectId: "p", cents: -100 },
        { partnerId: "b", accountId: "R", projectId: "p", cents: 50 },
        { partnerId: "c", accountId: "R", projectId: "p", cents: 50 },
        { partnerId: "c", accountId: "L", projectId: "p", cents: -50 },
        { partnerId: "d", accountId: "X", projectId: "p", cents: -10 },
      ], "p", (partnerId, net) => (partnerId === "d" ? null : net > 0 ? "R" : "L"));
      assert.deepEqual(result.lines, [
        { partnerId: "a", accountId: "R", projectId: "p", cents: -100 },
        { partnerId: "a", accountId: "L", projectId: "p", cents: 100 },
        { partnerId: "c", accountId: "R", projectId: "p", cents: -50 },
        { partnerId: "c", accountId: "L", projectId: "p", cents: 50 },
      ]);
      assert.deepEqual(result.skipped, ["d"]);
    });

    await t.test("Auswertung shows the open items per partner and account", async () => {
      const data = await loadProjectSettlement(owner.id, weekend.id);
      assert.ok(data);
      assert.deepEqual(data.columns.map((column) => column.name), ["Forderungen gegenüber Personen", "Erhaltene Anzahlungen", "Verbindlichkeiten gegenüber Personen"]);
      const rows = Object.fromEntries(data.partners.map((row) => [row.name, row]));
      assert.deepEqual(Object.keys(rows), ["Anna", "Ben", "Carla"]);
      assert.deepEqual(rows.Anna.cells, { [receivable.id]: 22000, [received.id]: -10000 });
      assert.equal(rows.Anna.net, 12000);
      assert.equal(rows.Anna.overall, 2000);
      assert.equal(rows.Ben.net, -24000);
      assert.equal(rows.Carla.net, 0);
      assert.equal(rows.Carla.settlementLines, 0);
      assert.equal(data.expenses, 12000);
      assert.equal(await loadProjectSettlement(owner.id, "missing"), null);
    });

    await t.test("Abrechnungsbuchungssatz leaves one receivable or liability per partner", async () => {
      const before = await loadProjectSettlement(owner.id, weekend.id);
      assert.ok(before);
      const lines = before.draft.lines;
      assert.equal(lines.reduce((sum, line) => sum + toCents(line.amount), 0), 0);
      assert.equal(before.draft.description, "Abrechnung Wochenende");
      await createOwnedJournal(owner.id, {
        date: "2026-11-30", description: before.draft.description,
        lines: lines.map((line) => {
          const cents = toCents(line.amount);
          return { accountId: line.accountId, debit: cents > 0 ? amount(cents) : "", credit: cents < 0 ? amount(cents) : "", description: "", partner: { id: line.partnerId! }, projectId: line.projectId };
        }),
      });
      const after = await loadProjectSettlement(owner.id, weekend.id);
      assert.ok(after);
      const rows = Object.fromEntries(after.partners.map((row) => [row.name, row]));
      assert.deepEqual(rows.Anna.cells, { [receivable.id]: 12000 });
      assert.deepEqual(rows.Ben.cells, { [liability.id]: -24000 });
      assert.equal(rows.Anna.overall, 2000);
      assert.equal(after.draft.lines.length, 0);
    });
  } finally {
    await prisma.journal.deleteMany({ where: { ownerId: { in: userIds } } });
    await prisma.project.deleteMany({ where: { ownerId: { in: userIds } } });
    await prisma.partner.deleteMany({ where: { ownerId: { in: userIds } } });
    await prisma.bookingAccount.deleteMany({ where: { ownerId: { in: userIds } } });
    await prisma.user.deleteMany({ where: { id: { in: userIds } } });
    await prisma.$disconnect();
  }
});
