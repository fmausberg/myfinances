import type { Metadata } from "next";
import { requireSession } from "@/lib/session";
import { prisma } from "@/lib/prisma";
import { accountTreeSelect } from "@/lib/booking-account-data";
import { AccountManager } from "./account-manager";

export const metadata: Metadata = { title: "Meine Buchungskonten | My Finances" };

export default async function BookingAccountsPage() {
  const { user } = await requireSession();
  const accounts = await prisma.bookingAccount.findMany({
    where: { ownerId: user.id },
    orderBy: [{ position: "asc" }, { number: "asc" }],
    select: accountTreeSelect,
  });
  return (
    <main className="flex-1 bg-slate-50 px-6 py-10 text-slate-900">
      <div className="mx-auto max-w-5xl">
        <AccountManager accounts={accounts} />
      </div>
    </main>
  );
}
