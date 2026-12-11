import type { Metadata } from "next";
import Link from "next/link";
import { notFound } from "next/navigation";
import { requireSession } from "@/lib/session";
import { prisma } from "@/lib/prisma";
import { loadPartnerStatement, type StatementGroup } from "@/lib/partner-statement";
import { StatementActions } from "./statement-actions";

export async function generateMetadata({ params }: PageProps<"/partners/[id]">): Promise<Metadata> {
  const { user } = await requireSession();
  const { id } = await params;
  const partner = await prisma.partner.findFirst({ where: { id, ownerId: user.id }, select: { name: true } });
  return { title: `${partner ? `Abrechnung ${partner.name}` : "Abrechnung"} | My Finances` };
}

const money = new Intl.NumberFormat("de-DE", { style: "currency", currency: "EUR" });
const day = new Intl.DateTimeFormat("de-DE", { dateStyle: "medium", timeZone: "UTC" });
const formatDay = (iso: string) => day.format(new Date(iso + "T00:00:00Z"));
const amount = (cents: number) => <span className={cents < 0 ? "text-red-700" : ""}>{money.format(cents / 100)}</span>;

/** "Anna schuldet dir 12,00 €" from the owner's point of view; positive: the partner owes. */
function balanceText(name: string, cents: number) {
  if (cents === 0) return "Ihr seid quitt.";
  return cents > 0 ? `${name} schuldet dir ${money.format(cents / 100)}.` : `Du schuldest ${name} ${money.format(-cents / 100)}.`;
}

/**
 * Abrechnung with a partner: what is open and what it was for, e.g. the costs
 * of a shared holiday by purpose. Copied as text or printed for the partner.
 */
export default async function PartnerStatementPage({ params, searchParams }: PageProps<"/partners/[id]">) {
  const { user } = await requireSession();
  const { id } = await params;
  const search = await searchParams;
  const data = await loadPartnerStatement(user.id, id, Array.isArray(search.project) ? search.project[0] : search.project);
  if (!data) notFound();
  const name = data.partner.name;
  const today = new Date().toISOString().slice(0, 10);

  // Plain text for a message to the partner, addressed to them.
  const message = [
    `Abrechnung${data.project ? ` ${data.project.label}` : ""} – Stand ${formatDay(today)}`,
    "",
    ...data.purposes.map((group) => `${group.label}: ${money.format(group.net / 100)}`),
    "",
    data.balance === 0 ? "Wir sind quitt." : data.balance > 0
      ? `Offen: Du schuldest mir ${money.format(data.balance / 100)}.`
      : `Offen: Ich schulde dir ${money.format(-data.balance / 100)}.`,
    "",
    "Einzelposten:",
    ...data.items.map((item) => `${formatDay(item.date)} ${item.text ?? item.account}${item.purpose ? ` (${item.purpose})` : ""}: ${money.format(item.cents / 100)}`
      + (item.split ? ` – Anteil an ${money.format(Math.abs(item.split.totalCents) / 100)}, ${item.split.people} Personen` : "")),
  ].join("\n");

  return (
    <main className="flex-1 bg-slate-50 px-6 py-10 text-slate-900 print:bg-white print:p-0">
      <div className="mx-auto max-w-5xl">
        <Link href="/partners" className="text-sm text-emerald-700 hover:underline print:hidden">← Partner</Link>
        <div className="mt-3 flex flex-wrap items-end justify-between gap-4">
          <div className="mr-auto">
            <p className="text-sm text-slate-500">Abrechnung · Stand {formatDay(today)}{data.project && <> · Projekt {data.project.label}</>}</p>
            <h1 className="mt-1 text-3xl font-semibold">{name}</h1>
          </div>
          <form method="get" className="flex items-end gap-2 print:hidden">
            <div>
              <label htmlFor="project" className="text-sm font-medium">Projekt</label><br />
              <select id="project" name="project" defaultValue={data.project?.id ?? ""} className="mt-1 rounded-lg border border-slate-300 bg-white px-3 py-2 text-sm">
                <option value="">Alle Buchungen</option>
                {data.projectOptions.map((option) => <option key={option.id} value={option.id}>{"  ".repeat(option.depth)}{option.label.split(" › ").at(-1)}</option>)}
              </select>
            </div>
            <button type="submit" className="rounded-lg border border-slate-300 bg-white px-4 py-2 text-sm hover:bg-slate-50">Anzeigen</button>
          </form>
        </div>

        <section className={`mt-6 rounded-xl border p-6 shadow-sm ${data.balance > 0 ? "border-emerald-200 bg-emerald-50" : data.balance < 0 ? "border-amber-200 bg-amber-50" : "border-slate-200 bg-white"}`}>
          <p className="text-sm text-slate-600">Offener Saldo{data.project ? " im Projekt" : ""}</p>
          <p className="mt-1 text-2xl font-semibold">{balanceText(name, data.balance)}</p>
          {data.project && data.overallBalance !== data.balance && <p className="mt-2 text-sm text-slate-600">
            Über alle Buchungen (inklusive Zahlungen ohne Projekt): {balanceText(name, data.overallBalance)}
          </p>}
          <StatementActions message={message} />
        </section>

        {data.items.length === 0
          ? <p role="status" className="mt-6 rounded-xl border border-dashed border-slate-300 p-10 text-center text-sm text-slate-600">
            Keine offenen Posten mit {name}. Teile eine Ausgabe im Buchungssatz über „Aufteilen“ oder buche eine Forderung mit {name} als Partner.
          </p>
          : <>
            <div className="mt-6 grid gap-6 lg:grid-cols-2">
              <GroupTable title="Wofür" groups={data.purposes} name={name} />
              {!data.project && data.projects.some((group) => group.id) && <GroupTable title="Nach Projekt" groups={data.projects} name={name} />}
            </div>

            <section className="mt-6 rounded-xl border border-slate-200 bg-white shadow-sm" aria-labelledby="statement-items">
              <h2 id="statement-items" className="px-5 pt-5 text-lg font-semibold">Einzelposten</h2>
              <div className="mt-3 overflow-x-auto">
                <table className="w-full min-w-[760px] text-sm">
                  <thead className="bg-slate-50 text-left text-xs text-slate-500">
                    <tr>
                      <th scope="col" className="px-4 py-2 font-medium">Datum</th>
                      <th scope="col" className="px-4 py-2 font-medium">Beschreibung</th>
                      <th scope="col" className="px-4 py-2 font-medium">Zweck</th>
                      <th scope="col" className="px-4 py-2 font-medium">Projekt</th>
                      <th scope="col" className="px-4 py-2 text-right font-medium">Betrag</th>
                      <th scope="col" className="px-4 py-2 text-right font-medium">Saldo</th>
                    </tr>
                  </thead>
                  <tbody className="tabular-nums">
                    {data.items.map((item) => <tr key={item.id} className="border-t border-slate-100 align-top">
                      <td className="whitespace-nowrap px-4 py-2">{formatDay(item.date)}</td>
                      <td className="px-4 py-2">
                        <Link href={`/journal/${item.journal.id}`} className="hover:text-emerald-700 hover:underline print:no-underline">{item.text ?? item.account}</Link>
                        {item.split && <span className="block text-xs text-slate-500">Anteil an {money.format(Math.abs(item.split.totalCents) / 100)} · {item.split.people} Personen</span>}
                        {item.isClearingLine && <span className="block text-xs text-slate-500">Abgrenzung</span>}
                      </td>
                      <td className="px-4 py-2">{item.purpose ?? <span className="text-slate-400">–</span>}</td>
                      <td className="px-4 py-2">{item.project ?? <span className="text-slate-400">–</span>}</td>
                      <td className="whitespace-nowrap px-4 py-2 text-right">{amount(item.cents)}</td>
                      <td className="whitespace-nowrap px-4 py-2 text-right text-slate-600">{amount(item.running)}</td>
                    </tr>)}
                  </tbody>
                </table>
              </div>
              <p className="px-5 py-4 text-xs text-slate-500">Positive Beträge: {name} schuldet dir mehr (z. B. dein Anteil ausgelegt). Negative: {name} hat gezahlt oder für dich ausgelegt.</p>
            </section>
          </>}
      </div>
    </main>
  );
}

function GroupTable({ title, groups, name }: { title: string; groups: StatementGroup[]; name: string }) {
  const total = groups.reduce((sum, group) => sum + group.net, 0);
  return (
    <section className="rounded-xl border border-slate-200 bg-white p-5 shadow-sm">
      <h2 className="text-lg font-semibold">{title}</h2>
      <table className="mt-3 w-full text-sm tabular-nums">
        <thead className="text-left text-xs text-slate-500">
          <tr>
            <th scope="col" className="py-1.5 pr-3 font-medium" />
            <th scope="col" className="py-1.5 pr-3 text-right font-medium" title={`Für ${name} ausgelegt`}>Ausgelegt</th>
            <th scope="col" className="py-1.5 pr-3 text-right font-medium" title={`Von ${name} gezahlt oder ausgelegt`}>Gezahlt</th>
            <th scope="col" className="py-1.5 text-right font-medium">Offen</th>
          </tr>
        </thead>
        <tbody>
          {groups.map((group) => <tr key={group.id ?? ""} className="border-t border-slate-100">
            <th scope="row" className={`py-1.5 pr-3 text-left font-normal ${group.id ? "" : "italic text-slate-600"}`}>{group.label}</th>
            <td className="py-1.5 pr-3 text-right">{group.charged ? money.format(group.charged / 100) : ""}</td>
            <td className="py-1.5 pr-3 text-right">{group.credited ? money.format(group.credited / 100) : ""}</td>
            <td className="py-1.5 text-right font-medium">{amount(group.net)}</td>
          </tr>)}
        </tbody>
        <tfoot>
          <tr className="border-t-2 border-slate-300 font-semibold">
            <th scope="row" colSpan={3} className="py-1.5 pr-3 text-left">Saldo</th>
            <td className="py-1.5 text-right">{amount(total)}</td>
          </tr>
        </tfoot>
      </table>
    </section>
  );
}
