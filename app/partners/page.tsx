import type { Metadata } from "next";
import { requireSession } from "@/lib/session";
import { prisma } from "@/lib/prisma";
import { loadPartnerBalances } from "@/lib/partner-statement";
import { PartnerManager } from "./partner-manager";

export const metadata: Metadata = { title: "Partner | My Finances" };

export default async function PartnersPage() {
  const { user } = await requireSession();
  const [partners, balances] = await Promise.all([prisma.partner.findMany({
    where: { ownerId: user.id },
    orderBy: [{ name: "asc" }, { number: "asc" }],
    select: {
      id: true, number: true, type: true, name: true,
      email: true, notes: true, contactLink: true,
    },
  }), loadPartnerBalances(user.id)]);

  return (
    <main className="flex-1 bg-slate-50 px-6 py-10 text-slate-900">
      <div className="mx-auto max-w-4xl">
        <PartnerManager partners={partners.map((partner) => ({ ...partner, balance: balances.get(partner.id)?.cents ?? 0, hasItems: balances.has(partner.id) }))} />
      </div>
    </main>
  );
}
