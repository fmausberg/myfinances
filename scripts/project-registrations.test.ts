import "dotenv/config";
import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { test } from "node:test";
import { prisma } from "../lib/prisma";
import { toCents } from "../lib/journal";
import {
  RegistrationError, deleteProjectRegistration, loadProjectRegistrations, saveProjectRegistration, suggestDeposit,
} from "../lib/project-registration";
import { loadProjectSettlement } from "../lib/project-settlement";

test("Project registrations", async (t) => {
  const userIds: string[] = [];
  try {
    const owner = await prisma.user.create({ data: { name: "Registration test", email: `registration-${randomUUID()}@example.com` } });
    const stranger = await prisma.user.create({ data: { name: "Other", email: `registration-other-${randomUUID()}@example.com` } });
    userIds.push(owner.id, stranger.id);
    const receivable = await prisma.bookingAccount.create({ data: { name: "Forderungen gegenüber Personen und Unternehmen", type: "RECEIVABLES", ownerId: owner.id } });
    const received = await prisma.bookingAccount.create({ data: { name: "Erhaltene Anzahlungen", type: "LIABILITIES", ownerId: owner.id } });
    const anna = await prisma.partner.create({ data: { name: "Anna", type: "NATURAL_PERSON", ownerId: owner.id } });
    const ben = await prisma.partner.create({ data: { name: "Ben", type: "NATURAL_PERSON", ownerId: owner.id } });
    const weekend = await prisma.project.create({ data: { name: "Wochenende", ownerId: owner.id } });
    const foreign = await prisma.project.create({ data: { name: "Fremd", ownerId: stranger.id } });

    const journalLines = (journalId: string) => prisma.journalLine.findMany({
      where: { journalId }, orderBy: { position: "asc" }, select: { bookingAccountId: true, amount: true, partnerId: true, projectId: true },
    });

    await t.test("suggestDeposit takes the most frequent amount, the latest on a tie", () => {
      assert.equal(suggestDeposit([]), null);
      assert.equal(suggestDeposit([null, 0]), null);
      assert.equal(suggestDeposit([10000, 15000, 10000]), 10000);
      assert.equal(suggestDeposit([10000, 15000]), 15000);
      assert.equal(suggestDeposit([15000, 10000, 10000, 15000]), 15000);
    });

    let annaId = "";
    await t.test("an Anmeldung with Anzahlung books Forderung an Erhaltene Anzahlungen", async () => {
      const saved = await saveProjectRegistration(owner.id, weekend.id, null, { partner: { id: anna.id }, date: "2026-12-01", deposit: "100" });
      annaId = saved.id;
      assert.ok(saved.journalId);
      const journal = await prisma.journal.findUniqueOrThrow({ where: { id: saved.journalId }, select: { date: true, description: true, transactionId: true } });
      assert.equal(journal.date.toISOString().slice(0, 10), "2026-12-01");
      assert.equal(journal.description, "Anmeldung Anna · Wochenende");
      assert.deepEqual((await journalLines(saved.journalId)).map((line) => [line.bookingAccountId, line.amount.toFixed(2), line.partnerId, line.projectId]), [
        [receivable.id, "100.00", anna.id, weekend.id],
        [received.id, "-100.00", anna.id, weekend.id],
      ]);
      const { rows, suggestedDeposit } = await loadProjectRegistrations(owner.id, weekend.id);
      assert.deepEqual(rows.map((row) => [row.partner.name, row.registeredAt, row.deposit]), [["Anna", "2026-12-01", 10000]]);
      assert.equal(suggestedDeposit, 10000);
    });

    await t.test("a new partner is created and a second Anmeldung of the same partner is refused", async () => {
      await saveProjectRegistration(owner.id, weekend.id, null, { partner: { name: "Carla", type: "NATURAL_PERSON" }, date: "2026-12-02", deposit: "150,00" });
      await saveProjectRegistration(owner.id, weekend.id, null, { partner: { id: ben.id }, date: "2026-12-03", deposit: "150" });
      assert.equal((await loadProjectRegistrations(owner.id, weekend.id)).suggestedDeposit, 15000);
      await assert.rejects(saveProjectRegistration(owner.id, weekend.id, null, { partner: { id: anna.id }, date: "2026-12-04", deposit: "" }), RegistrationError);
      await assert.rejects(saveProjectRegistration(owner.id, weekend.id, null, { partner: { id: ben.id }, date: "2026-12-04", deposit: "-5" }), RegistrationError);
      await assert.rejects(saveProjectRegistration(owner.id, foreign.id, null, { partner: { id: anna.id }, date: "2026-12-04", deposit: "" }), RegistrationError);
      await assert.rejects(saveProjectRegistration(stranger.id, weekend.id, annaId, { partner: { id: anna.id }, date: "2026-12-04", deposit: "" }), RegistrationError);
    });

    await t.test("changing the Anmeldung rewrites its journal; without Anzahlung it is deleted", async () => {
      const before = await prisma.projectParticipant.findUniqueOrThrow({ where: { id: annaId }, select: { journalId: true } });
      const saved = await saveProjectRegistration(owner.id, weekend.id, annaId, { partner: { id: anna.id }, date: "2026-12-05", deposit: "120,50" });
      assert.equal(saved.journalId, before.journalId);
      const journal = await prisma.journal.findUniqueOrThrow({ where: { id: saved.journalId! }, select: { date: true } });
      assert.equal(journal.date.toISOString().slice(0, 10), "2026-12-05");
      assert.deepEqual((await journalLines(saved.journalId!)).map((line) => toCents(line.amount.toFixed(2))), [12050, -12050]);

      const cleared = await saveProjectRegistration(owner.id, weekend.id, annaId, { partner: { id: anna.id }, date: "2026-12-05", deposit: "" });
      assert.equal(cleared.journalId, null);
      assert.equal(await prisma.journal.count({ where: { id: before.journalId! } }), 0);
    });

    await t.test("a plain Teilnehmer becomes an Anmeldung", async () => {
      const dora = await prisma.partner.create({ data: { name: "Dora", type: "NATURAL_PERSON", ownerId: owner.id } });
      const plain = await prisma.projectParticipant.create({ data: { projectId: weekend.id, partnerId: dora.id, position: 10 } });
      const saved = await saveProjectRegistration(owner.id, weekend.id, null, { partner: { id: dora.id }, date: "2026-12-06", deposit: "150" });
      assert.equal(saved.id, plain.id);
    });

    await t.test("the Anzahlungen show up in the Auswertung", async () => {
      const data = await loadProjectSettlement(owner.id, weekend.id);
      assert.ok(data);
      const ben = data.partners.find((row) => row.name === "Ben");
      assert.deepEqual(ben?.cells, { [receivable.id]: 15000, [received.id]: -15000 });
    });

    await t.test("deleting an Anmeldung deletes its journal", async () => {
      const registration = await prisma.projectParticipant.findFirstOrThrow({ where: { projectId: weekend.id, partnerId: ben.id }, select: { id: true, journalId: true } });
      await deleteProjectRegistration(owner.id, registration.id);
      assert.equal(await prisma.projectParticipant.count({ where: { id: registration.id } }), 0);
      assert.equal(await prisma.journal.count({ where: { id: registration.journalId! } }), 0);
      await assert.rejects(deleteProjectRegistration(owner.id, registration.id), RegistrationError);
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
