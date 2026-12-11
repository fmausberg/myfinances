import type { Metadata } from "next";
import Link from "next/link";
import { requireSession } from "@/lib/session";
import { prisma } from "@/lib/prisma";
import { accrualSuggestions, postingAccountOptions, postingAccountSelect } from "@/lib/journal";
import { projectOptions, projectSelect } from "@/lib/project";
import { loadProjectParticipants } from "@/lib/project-service";
import { splitShareSuggestions } from "@/lib/split";
import { JournalEditor } from "../[id]/journal-editor";

export const metadata: Metadata = { title: "Neuer Buchungssatz | My Finances" };

export default async function NewJournalPage() {
  const { user } = await requireSession();
  const [accounts, partners, projects, participants] = await Promise.all([
    prisma.bookingAccount.findMany({ where: { ownerId: user.id }, select: postingAccountSelect }),
    prisma.partner.findMany({ where: { ownerId: user.id }, orderBy: { name: "asc" }, select: { id: true, name: true, type: true } }),
    prisma.project.findMany({ where: { ownerId: user.id }, select: projectSelect }),
    loadProjectParticipants(user.id),
  ]);
  const options = postingAccountOptions(accounts);
  return (
    <main className="flex-1 bg-slate-50 px-6 py-10 text-slate-900">
      <div className="mx-auto w-full">
        <Link href="/journal" className="text-sm text-emerald-700 hover:underline">← Buchungssätze</Link>
        <section className="mt-4 rounded-xl border border-slate-200 bg-white p-6 shadow-sm">
          <h1 className="text-2xl font-semibold">Neuer Buchungssatz</h1>
          <JournalEditor
            journalId={null}
            date={new Date().toISOString().slice(0, 10)}
            currency="EUR"
            description={null}
            descriptionPlaceholder="z. B. Verpflegungspauschale Dienstreise"
            transactionLine={null}
            paymentDay={null}
            accrualAccounts={{}}
            accrualSuggestions={accrualSuggestions(accounts, options)}
            shareSuggestions={splitShareSuggestions(accounts, options)}
            projectParticipants={participants}
            lines={[]}
            partners={partners}
            projects={projectOptions(projects)}
            defaultPartnerId={null}
            options={options}
            unavailable={[]}
            backHref="/journal"
          />
        </section>
      </div>
    </main>
  );
}
