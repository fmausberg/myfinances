import "dotenv/config";
import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { test } from "node:test";
import { prisma } from "../lib/prisma";
import { createOwnedCheckpoint } from "../lib/balance-service";
import { TransactionError, createOwnedTransaction, deleteOwnedTransaction, updateOwnedTransaction } from "../lib/transaction-service";

const date = (day: number) => new Date(Date.UTC(2026, 10, day)); // November 2026
const iso = (day: number) => date(day).toISOString().slice(0, 10);

function form(values: Record<string, string>) {
  const data = new FormData();
  for (const [key, value] of Object.entries(values)) data.set(key, value);
  return data;
}

test("Manual bookings", async (t) => {
  const suffix = randomUUID();
  const userIds: string[] = [];
  try {
    const owner = await prisma.user.create({ data: { name: "Manual test", email: `manual-${suffix}@example.com` } });
    const stranger = await prisma.user.create({ data: { name: "Other", email: `manual-other-${suffix}@example.com` } });
    userIds.push(owner.id, stranger.id);

    async function newBucket(name: string, isArchived = false) {
      const account = await prisma.bookingAccount.create({ data: { name, ownerId: owner.id, type: "LIQUID_ASSETS", isArchived } });
      return prisma.bucket.create({ data: { name, ownerId: owner.id, bookingAccountId: account.id } });
    }
    const entry = (bucketId: string, values: Record<string, string> = {}) =>
      form({ bucketId, date: iso(12), direction: "out", amount: "4,50", ...values });
    const adjustment = async (id: string) => (await prisma.transaction.findUniqueOrThrow({ where: { id } })).amount.toFixed(2);

    await t.test("creates signed bookings and re-balances the next checkpoint", async () => {
      const bucket = await newBucket("Barkasse");
      await createOwnedCheckpoint(owner.id, form({ bucketId: bucket.id, date: iso(10), balance: "100" }));
      const cp = await createOwnedCheckpoint(owner.id, form({ bucketId: bucket.id, date: iso(15), balance: "90,50" }));
      assert.equal(await adjustment(cp.adjustmentId), "-9.50");

      const out = await createOwnedTransaction(owner.id, entry(bucket.id, { counterpartyName: "Bäckerei", description: "Brötchen" }));
      const created = await prisma.transaction.findUniqueOrThrow({ where: { id: out.id } });
      assert.equal(created.amount.toFixed(2), "-4.50");
      assert.equal(created.source, "MANUAL");
      assert.equal(created.description, "Brötchen");
      assert.equal(await adjustment(cp.adjustmentId), "-5.00");

      await createOwnedTransaction(owner.id, entry(bucket.id, { direction: "in", amount: "1.000,00" }));
      assert.equal(await adjustment(cp.adjustmentId), "-1005.00");
    });

    await t.test("edit and delete re-balance; only manual bookings are editable", async () => {
      const bucket = await newBucket("Edit");
      const cp = await createOwnedCheckpoint(owner.id, form({ bucketId: bucket.id, date: iso(20), balance: "0" }));
      const booking = await createOwnedTransaction(owner.id, entry(bucket.id, { amount: "10" }));
      assert.equal(await adjustment(cp.adjustmentId), "10.00", "first checkpoint = opening balance");

      await updateOwnedTransaction(owner.id, booking.id, form({ date: iso(13), direction: "out", amount: "25" }));
      assert.equal(await adjustment(cp.adjustmentId), "25.00");
      await deleteOwnedTransaction(owner.id, booking.id);
      assert.equal(await prisma.transaction.count({ where: { id: booking.id } }), 0);
      assert.equal(await adjustment(cp.adjustmentId), "0.00");

      await assert.rejects(updateOwnedTransaction(owner.id, cp.adjustmentId, entry(bucket.id)), TransactionError, "adjustments are system bookings");
      await assert.rejects(deleteOwnedTransaction(owner.id, cp.adjustmentId), TransactionError);
    });

    await t.test("links a partner by exact name", async () => {
      const bucket = await newBucket("Partner");
      const partner = await prisma.partner.create({ data: { ownerId: owner.id, type: "LEGAL_ENTITY", name: "Kiosk Müller" } });
      const linked = await createOwnedTransaction(owner.id, entry(bucket.id, { counterpartyName: "kiosk müller" }));
      assert.equal((await prisma.transaction.findUniqueOrThrow({ where: { id: linked.id } })).counterpartyId, partner.id);
      await updateOwnedTransaction(owner.id, linked.id, form({ date: iso(12), direction: "out", amount: "1", counterpartyName: "Jemand" }));
      assert.equal((await prisma.transaction.findUniqueOrThrow({ where: { id: linked.id } })).counterpartyId, null);
    });

    await t.test("validation and access", async () => {
      const bucket = await newBucket("Checks");
      const archived = await newBucket("Alt", true);
      for (const values of [{ amount: "0" } as Record<string, string>, { amount: "-5" }, { amount: "1,234" }, { amount: "abc" }, { direction: "" }, { date: "2026-02-30" }]) {
        await assert.rejects(createOwnedTransaction(owner.id, entry(bucket.id, values)), TransactionError, JSON.stringify(values));
      }
      await assert.rejects(createOwnedTransaction(owner.id, entry(archived.id)), TransactionError);
      await assert.rejects(createOwnedTransaction(stranger.id, entry(bucket.id)), TransactionError);
      const own = await createOwnedTransaction(owner.id, entry(bucket.id));
      await assert.rejects(updateOwnedTransaction(stranger.id, own.id, entry(bucket.id)), TransactionError);
      await assert.rejects(deleteOwnedTransaction(stranger.id, own.id), TransactionError);
    });
  } finally {
    const buckets = await prisma.bucket.findMany({ where: { ownerId: { in: userIds } }, select: { id: true } });
    const bucketIds = buckets.map((item) => item.id);
    await prisma.balanceCheckpoint.deleteMany({ where: { bucketId: { in: bucketIds } } });
    await prisma.transaction.deleteMany({ where: { bucketId: { in: bucketIds } } });
    await prisma.partner.deleteMany({ where: { ownerId: { in: userIds } } });
    await prisma.bucket.deleteMany({ where: { ownerId: { in: userIds } } });
    await prisma.bookingAccount.deleteMany({ where: { ownerId: { in: userIds } } });
    await prisma.user.deleteMany({ where: { id: { in: userIds } } });
    await prisma.$disconnect();
  }
});
