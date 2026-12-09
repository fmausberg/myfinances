import "dotenv/config";
import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { test } from "node:test";
import { prisma } from "../lib/prisma";
import { createOwnedCheckpoint, deleteOwnedCheckpoint, updateOwnedCheckpoint, withBalanceRecalculation } from "../lib/balance-service";
import { createOwnedImport, deleteOwnedImport, executeOwnedImport } from "../lib/transaction-import-service";
import { parseCsv, suggestMapping } from "../lib/csv-import";

const date = (day: number) => new Date(Date.UTC(2026, 10, day)); // November 2026
const iso = (day: number) => date(day).toISOString().slice(0, 10);

function form(values: Record<string, string>) {
  const data = new FormData();
  for (const [key, value] of Object.entries(values)) data.set(key, value);
  return data;
}

test("Balance checkpoints and automatic adjustment bookings", async (t) => {
  const suffix = randomUUID();
  const userIds: string[] = [];
  try {
    const owner = await prisma.user.create({ data: { name: "Balance test", email: `balance-${suffix}@example.com` } });
    const stranger = await prisma.user.create({ data: { name: "Other", email: `balance-other-${suffix}@example.com` } });
    userIds.push(owner.id, stranger.id);

    async function newBucket(name: string) {
      const account = await prisma.bookingAccount.create({ data: { name, ownerId: owner.id, type: "LIQUID_ASSETS" } });
      return prisma.bucket.create({ data: { name, ownerId: owner.id, bookingAccountId: account.id } });
    }
    const book = (bucketId: string, day: number, amount: string, description = "Buchung") =>
      withBalanceRecalculation(bucketId, (tx) => tx.transaction.create({ data: { bucketId, occurredAt: date(day), amount, description } }));
    const checkpoint = (bucketId: string, day: number, balance: string) =>
      createOwnedCheckpoint(owner.id, form({ bucketId, date: iso(day), balance }));
    const adjustment = async (adjustmentId: string) => {
      const item = await prisma.transaction.findUniqueOrThrow({ where: { id: adjustmentId } });
      return { amount: item.amount.toFixed(2), day: item.occurredAt.getUTCDate(), description: item.description };
    };
    const balanceAt = async (bucketId: string, day: number) =>
      (await prisma.transaction.aggregate({ where: { bucketId, occurredAt: { lte: date(day) } }, _sum: { amount: true } }))._sum.amount?.toFixed(2);

    await t.test("example: checkpoint 100, +10, +20, checkpoint 115 → -15; beer -15 → 0", async () => {
      const bucket = await newBucket("Barkasse");
      const first = await checkpoint(bucket.id, 10, "100");
      assert.deepEqual(await adjustment(first.adjustmentId), { amount: "100.00", day: 9, description: "Anfangsbestand (berechnet aus Saldo vom 10.11.2026)" });
      await book(bucket.id, 11, "10");
      await book(bucket.id, 12, "20");
      const second = await checkpoint(bucket.id, 15, "115");
      assert.equal((await adjustment(second.adjustmentId)).amount, "-15.00");
      assert.equal(await balanceAt(bucket.id, 15), "115.00");

      await book(bucket.id, 13, "-15", "Bier");
      assert.equal((await adjustment(second.adjustmentId)).amount, "0.00");
      assert.equal((await adjustment(first.adjustmentId)).amount, "100.00", "earlier checkpoint is untouched");
      assert.equal(await balanceAt(bucket.id, 15), "115.00");
    });

    await t.test("opening balance is derived retroactively from bookings before the first checkpoint", async () => {
      const bucket = await newBucket("Giro");
      await book(bucket.id, 5, "50");
      await book(bucket.id, 6, "-20");
      const first = await checkpoint(bucket.id, 7, "100");
      assert.deepEqual((await adjustment(first.adjustmentId)), { amount: "70.00", day: 4, description: "Anfangsbestand (berechnet aus Saldo vom 07.11.2026)" });
      assert.equal(await balanceAt(bucket.id, 4), "70.00");
      assert.equal(await balanceAt(bucket.id, 7), "100.00");

      await book(bucket.id, 2, "5");
      const moved = await adjustment(first.adjustmentId);
      assert.deepEqual([moved.amount, moved.day], ["65.00", 1], "an older booking moves and reduces the opening balance");

      await book(bucket.id, 7, "1");
      assert.equal((await adjustment(first.adjustmentId)).amount, "64.00", "a booking on the checkpoint day is included (end of day)");
      await book(bucket.id, 8, "1000");
      assert.equal((await adjustment(first.adjustmentId)).amount, "64.00", "a booking after the checkpoint is not included");
    });

    await t.test("only the next checkpoint absorbs a change; deleting re-anchors the following one", async () => {
      const bucket = await newBucket("Kette");
      const a = await checkpoint(bucket.id, 1, "100");
      await book(bucket.id, 2, "10");
      const b = await checkpoint(bucket.id, 3, "110");
      await book(bucket.id, 4, "10");
      const c = await checkpoint(bucket.id, 5, "120");
      assert.deepEqual(await Promise.all([a, b, c].map(async (x) => (await adjustment(x.adjustmentId)).amount)), ["100.00", "0.00", "0.00"]);

      await book(bucket.id, 2, "-7");
      assert.deepEqual(await Promise.all([a, b, c].map(async (x) => (await adjustment(x.adjustmentId)).amount)), ["100.00", "7.00", "0.00"]);

      await updateOwnedCheckpoint(owner.id, b.id, form({ date: iso(3), balance: "103,00", note: "korrigiert" }));
      assert.deepEqual(await Promise.all([b, c].map(async (x) => (await adjustment(x.adjustmentId)).amount)), ["0.00", "7.00"]);

      await deleteOwnedCheckpoint(owner.id, b.id);
      assert.equal(await prisma.transaction.count({ where: { id: b.adjustmentId } }), 0);
      assert.equal((await adjustment(c.adjustmentId)).amount, "7.00", "c is now measured against a: 120 - 100 - 13");
      assert.equal(await balanceAt(bucket.id, 5), "120.00");
    });

    await t.test("validation, duplicate days and ownership", async () => {
      const bucket = await newBucket("Regeln");
      await checkpoint(bucket.id, 10, "1.234,56");
      await assert.rejects(checkpoint(bucket.id, 10, "5"), /bereits einen Saldo/);
      await assert.rejects(checkpoint(bucket.id, 11, "abc"), /Zahl/);
      await assert.rejects(createOwnedCheckpoint(owner.id, form({ bucketId: bucket.id, date: "31.11.2026", balance: "1" })), /Datum/);
      await assert.rejects(createOwnedCheckpoint(stranger.id, form({ bucketId: bucket.id, date: iso(12), balance: "1" })), /nicht gefunden/);
      const [own] = await prisma.balanceCheckpoint.findMany({ where: { bucketId: bucket.id } });
      assert.equal(own.balance.toFixed(2), "1234.56");
      await assert.rejects(deleteOwnedCheckpoint(stranger.id, own.id), /nicht gefunden/);
      await assert.rejects(updateOwnedCheckpoint(stranger.id, own.id, form({ date: iso(10), balance: "1" })), /nicht gefunden/);
    });

    await t.test("CSV import and its undo recalculate adjustments", async () => {
      const bucket = await newBucket("Import");
      const first = await checkpoint(bucket.id, 1, "0");
      const cp = await checkpoint(bucket.id, 20, "100");
      assert.equal((await adjustment(cp.adjustmentId)).amount, "100.00");
      const csv = "Datum;Betrag\n05.11.2026;60,00\n06.11.2026;40,00\n";
      const record = await createOwnedImport(owner.id, (() => {
        const data = new FormData();
        data.set("bucketId", bucket.id);
        data.set("file", new File([csv], "kasse.csv"));
        return data;
      })());
      await executeOwnedImport(owner.id, record.id, suggestMapping(parseCsv(csv, ";"), 0, ";"));
      assert.equal((await adjustment(cp.adjustmentId)).amount, "0.00");
      assert.equal((await adjustment(first.adjustmentId)).amount, "0.00");
      await deleteOwnedImport(owner.id, record.id);
      assert.equal((await adjustment(cp.adjustmentId)).amount, "100.00");
      assert.equal(await prisma.transaction.count({ where: { id: cp.adjustmentId } }), 1, "undo keeps adjustment bookings");
    });

    await t.test("bookings with a time of day count towards the checkpoint of their day", async () => {
      const bucket = await newBucket("Uhrzeit");
      const first = await checkpoint(bucket.id, 1, "0");
      const cp = await checkpoint(bucket.id, 20, "30");
      const csv = "Datum;Betrag\n20.11.2026 14:35;30,00\n21.11.2026 08:00;5,00\n";
      const record = await createOwnedImport(owner.id, (() => {
        const data = new FormData();
        data.set("bucketId", bucket.id);
        data.set("file", new File([csv], "zeit.csv"));
        return data;
      })());
      const mapping = suggestMapping(parseCsv(csv, ";"), 0, ";");
      assert.equal(mapping.includeTime, true);
      await executeOwnedImport(owner.id, record.id, mapping);
      assert.equal((await adjustment(cp.adjustmentId)).amount, "0.00", "14:35 on the checkpoint day is before its end-of-day balance");
      assert.equal((await adjustment(first.adjustmentId)).amount, "0.00");
    });

    await t.test("concurrent bookings are serialized per bucket", async () => {
      const bucket = await newBucket("Parallel");
      await checkpoint(bucket.id, 1, "0");
      const cp = await checkpoint(bucket.id, 30, "0");
      await Promise.all(Array.from({ length: 8 }, (_, index) => book(bucket.id, 10 + index, "1")));
      assert.equal((await adjustment(cp.adjustmentId)).amount, "-8.00");
    });
  } finally {
    const buckets = await prisma.bucket.findMany({ where: { ownerId: { in: userIds } }, select: { id: true } });
    const bucketIds = buckets.map((item) => item.id);
    await prisma.balanceCheckpoint.deleteMany({ where: { bucketId: { in: bucketIds } } });
    await prisma.transaction.deleteMany({ where: { bucketId: { in: bucketIds } } });
    await prisma.transactionImport.deleteMany({ where: { ownerId: { in: userIds } } });
    await prisma.bucket.deleteMany({ where: { ownerId: { in: userIds } } });
    await prisma.bookingAccount.deleteMany({ where: { ownerId: { in: userIds } } });
    await prisma.user.deleteMany({ where: { id: { in: userIds } } });
    await prisma.$disconnect();
  }
});
