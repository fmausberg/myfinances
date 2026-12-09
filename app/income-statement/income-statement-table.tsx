"use client";

import { Fragment, useMemo, useState, type ReactNode } from "react";
import { useRouter } from "next/navigation";
import type { StatementAccount, StatementPartner, StatementValue } from "@/lib/income-statement";
import { reportLinesHref } from "@/lib/report-lines-href";
import { Toggle } from "@/components/report-toggle";
import { buildPeriods, fullDay, monthName, utc, type Month, type Year } from "@/lib/report-periods";

type Section = "INCOME" | "EXPENSES";
const SECTIONS: { type: Section; label: string }[] = [
  { type: "INCOME", label: "Erträge" },
  { type: "EXPENSES", label: "Aufwendungen" },
];
const RESULT = "RESULT";
const NO_PARTNER = "-";
const partnerRow = (accountId: string, partnerId: string) => `p:${accountId}:${partnerId}`;

type Column = { key: string; kind: "year" | "month" | "day" | "yearTotal" | "monthTotal" | "total" };
/** What a double click on a cell of the row lists: an account (with sub-accounts) or types, optionally one partner (null: without partner). */
type Drill = { account?: string; types?: string[]; partner?: string | null };

/** Sums per row id (account, partner row, section, result) and period key ("all", "2026", "2026-03", "2026-03-05"). */
function aggregate(accounts: StatementAccount[], values: StatementValue[]) {
  const byId = new Map(accounts.map((account) => [account.id, account]));
  const sums = new Map<string, Map<string, number>>();
  const filled = new Set<string>();
  const partnersOf = new Map<string, Set<string>>();
  const add = (id: string, keys: string[], cents: number) => {
    let map = sums.get(id);
    if (!map) sums.set(id, map = new Map());
    for (const key of keys) map.set(key, (map.get(key) ?? 0) + cents);
  };
  for (const value of values) {
    const keys = ["all", value.day.slice(0, 4), value.day.slice(0, 7), value.day];
    const account = byId.get(value.accountId);
    if (!account) continue;
    const partner = value.partnerId ?? NO_PARTNER;
    add(partnerRow(account.id, partner), keys, value.cents);
    partnersOf.set(account.id, (partnersOf.get(account.id) ?? new Set()).add(partner));
    const seen = new Set<string>();
    for (let current: StatementAccount | undefined = account; current && !seen.has(current.id); current = current.parentId ? byId.get(current.parentId) : undefined) {
      seen.add(current.id);
      add(current.id, keys, value.cents);
      filled.add(current.id);
    }
    add(account.type, keys, value.cents);
    add(RESULT, keys, account.type === "INCOME" ? value.cents : -value.cents);
    filled.add(account.type);
  }
  return { sums, filled, partnersOf };
}

export function IncomeStatementTable({ from, to, currency, accounts, partners, values, project, back }: {
  from: string; to: string; currency: string; accounts: StatementAccount[]; partners: StatementPartner[]; values: StatementValue[];
  /** Selected project filter and the URL of this report, for the drill-down to the journal lines. */
  project: string | null; back: string;
}) {
  const router = useRouter();
  const years = useMemo(() => buildPeriods(from, to), [from, to]);
  const { sums, filled, partnersOf } = useMemo(() => aggregate(accounts, values), [accounts, values]);
  const partnerNames = useMemo(() => new Map(partners.map((partner) => [partner.id, partner.name])), [partners]);
  const children = useMemo(() => {
    const ids = new Set(accounts.map((account) => account.id));
    const map = new Map<string, StatementAccount[]>();
    for (const account of accounts) {
      const parent = account.parentId && ids.has(account.parentId) ? account.parentId : account.type;
      map.set(parent, [...(map.get(parent) ?? []), account]);
    }
    return map;
  }, [accounts]);

  const [onlyFilled, setOnlyFilled] = useState(true);
  const [openYears, setOpenYears] = useState(() => new Set(years.length <= 3 ? years.map((year) => year.key) : []));
  const [openMonths, setOpenMonths] = useState(() => new Set<string>());
  const [closedRows, setClosedRows] = useState(() => new Set<string>());
  const [openPartners, setOpenPartners] = useState(() => new Set<string>());

  const toggle = (setter: (update: (current: Set<string>) => Set<string>) => void, key: string) => setter((current) => {
    const next = new Set(current);
    if (!next.delete(key)) next.add(key);
    return next;
  });

  const number = new Intl.NumberFormat("de-DE", { minimumFractionDigits: 2, maximumFractionDigits: 2 });
  const showTotal = years.length > 1;

  const columns: Column[] = [];
  for (const year of years) {
    if (!openYears.has(year.key)) { columns.push({ key: year.key, kind: "year" }); continue; }
    for (const month of year.months) {
      if (!openMonths.has(month.key)) { columns.push({ key: month.key, kind: "month" }); continue; }
      for (const day of month.days) columns.push({ key: day, kind: "day" });
      columns.push({ key: month.key, kind: "monthTotal" });
    }
    columns.push({ key: year.key, kind: "yearTotal" });
  }
  if (showTotal) columns.push({ key: "all", kind: "total" });
  const monthSpan = (month: Month) => (openMonths.has(month.key) ? month.days.length + 1 : 1);
  const yearSpan = (year: Year) => (openYears.has(year.key) ? year.months.reduce((sum, month) => sum + monthSpan(month), 0) + 1 : 1);

  const headClass = "border-b border-l border-slate-200 bg-slate-100 px-3 py-2 font-medium whitespace-nowrap";
  const sumHead = `${headClass} bg-slate-200/70`;
  const isSum = (column: Column) => column.kind === "yearTotal" || column.kind === "monthTotal" || column.kind === "total" || column.kind === "year";

  /** First and last day of a column, within the range of the report. */
  function period(column: Column): [string, string] {
    if (column.kind === "total") return [from, to];
    if (column.kind === "day") return [column.key, column.key];
    const year = years.find((item) => item.key === column.key.slice(0, 4))!;
    const months = column.key.length === 4 ? year.months : year.months.filter((month) => month.key === column.key);
    return [months[0].days[0], months[months.length - 1].days.at(-1)!];
  }

  function cells(id: string, strong: boolean, drill?: Drill) {
    const map = sums.get(id);
    return columns.map((column) => {
      const cents = map?.get(column.key);
      const weekend = column.kind === "day" && [0, 6].includes(utc(column.key).getUTCDay());
      const open = drill && cents !== undefined ? () => {
        const [start, end] = period(column);
        router.push(reportLinesHref({ report: "income", ...drill, from: start, to: end, project, back }));
      } : undefined;
      return <td key={column.kind + column.key} onDoubleClick={open} title={open ? "Doppelklick: Buchungszeilen anzeigen" : undefined}
        className={`whitespace-nowrap border-l border-t border-slate-100 px-3 py-1.5 text-right tabular-nums select-none ${open ? "cursor-pointer" : ""} ${isSum(column) ? "bg-slate-50" : weekend ? "bg-slate-50/60" : ""} ${strong ? "font-semibold" : ""} ${cents !== undefined && cents < 0 ? "text-red-700" : ""}`}>
        {cents === undefined ? <span className="text-slate-300">–</span> : number.format(cents / 100)}
      </td>;
    });
  }

  const labelCell = (depth: number, content: ReactNode) =>
    <th scope="row" className="sticky left-0 z-10 max-w-80 border-t border-slate-100 bg-white px-3 py-1.5 text-left font-normal" style={{ paddingLeft: `${0.75 + depth * 1.25}rem` }}>{content}</th>;

  function partnerRows(account: StatementAccount, depth: number): ReactNode[] {
    const ids = [...(partnersOf.get(account.id) ?? [])].sort((a, b) =>
      a === NO_PARTNER ? 1 : b === NO_PARTNER ? -1 : (partnerNames.get(a) ?? "").localeCompare(partnerNames.get(b) ?? "", "de"));
    return ids.map((partner) => <tr key={partnerRow(account.id, partner)} className="text-slate-600 hover:bg-emerald-50/40">
      {labelCell(depth, <span className="pl-5 italic">{partner === NO_PARTNER ? "Ohne Partner" : partnerNames.get(partner) ?? "Unbekannter Partner"}</span>)}
      {cells(partnerRow(account.id, partner), false, { account: account.id, partner: partner === NO_PARTNER ? null : partner })}
    </tr>);
  }

  const hasPartners = (accountId: string) => [...(partnersOf.get(accountId) ?? [])].some((partner) => partner !== NO_PARTNER);

  function accountRows(parent: string, depth: number): ReactNode[] {
    return (children.get(parent) ?? []).flatMap((account) => {
      if (onlyFilled && !filled.has(account.id)) return [];
      const kids = (children.get(account.id) ?? []).filter((child) => !onlyFilled || filled.has(child.id));
      const withPartners = hasPartners(account.id);
      // Accounts with sub-accounts open by default, partner level only on request.
      const open = kids.length ? !closedRows.has(account.id) : openPartners.has(account.id);
      const onToggle = () => kids.length ? toggle(setClosedRows, account.id) : toggle(setOpenPartners, account.id);
      const showPartners = withPartners && (kids.length ? open && openPartners.has(account.id) : open);
      return [
        <tr key={account.id} className="hover:bg-emerald-50/40">
          {labelCell(depth, <>
            {kids.length || withPartners
              ? <Toggle open={open} onClick={onToggle} label={account.name}><span className={kids.length ? "font-medium" : ""}>{account.name}</span></Toggle>
              : <span className="pl-5">{account.name}</span>}
            {kids.length > 0 && withPartners && open && <button type="button" onClick={() => toggle(setOpenPartners, account.id)} aria-expanded={openPartners.has(account.id)}
              className="ml-2 rounded px-1 text-xs text-slate-500 hover:bg-slate-200">{openPartners.has(account.id) ? "Partner ausblenden" : "Partner"}</button>}
            {account.isArchived && <span className="ml-2 text-xs text-slate-400">archiviert</span>}
          </>)}
          {cells(account.id, kids.length > 0, { account: account.id })}
        </tr>,
        ...(open && kids.length ? accountRows(account.id, depth + 1) : []),
        ...(showPartners ? partnerRows(account, depth + 1) : []),
      ];
    });
  }

  const withChildren = accounts.filter((account) => children.has(account.id)).map((account) => account.id);
  const allPartners = accounts.filter((account) => hasPartners(account.id)).map((account) => account.id);
  const toolbarButton = "rounded-lg border border-slate-300 bg-white px-3 py-1.5 hover:bg-slate-50";

  return (
    <section aria-label="Erfolgsrechnung" className="mt-6">
      <div className="flex flex-wrap items-center gap-x-6 gap-y-3 text-sm">
        <label className="inline-flex items-center gap-2">
          <input type="checkbox" checked={onlyFilled} onChange={(event) => setOnlyFilled(event.target.checked)} className="size-4 accent-emerald-700" />
          Nur Konten mit Buchungen im Zeitraum
        </label>
        <div className="flex flex-wrap items-center gap-2">
          <span className="text-slate-500">Zeilen:</span>
          <button type="button" className={toolbarButton} onClick={() => setClosedRows(new Set())}>Alle aufklappen</button>
          <button type="button" className={toolbarButton} onClick={() => { setClosedRows(new Set(withChildren)); setOpenPartners(new Set()); }}>Alle zuklappen</button>
        </div>
        <div className="flex flex-wrap items-center gap-2">
          <span className="text-slate-500">Partner:</span>
          <button type="button" className={toolbarButton} onClick={() => { setClosedRows(new Set()); setOpenPartners(new Set(allPartners)); }}>Alle zeigen</button>
          <button type="button" className={toolbarButton} onClick={() => setOpenPartners(new Set())}>Ausblenden</button>
        </div>
        <div className="flex flex-wrap items-center gap-2">
          <span className="text-slate-500">Spalten:</span>
          <button type="button" className={toolbarButton} onClick={() => { setOpenYears(new Set()); setOpenMonths(new Set()); }}>Jahre</button>
          <button type="button" className={toolbarButton} onClick={() => { setOpenYears(new Set(years.map((year) => year.key))); setOpenMonths(new Set()); }}>Monate</button>
        </div>
      </div>

      <div role="region" aria-label="Erfolgsrechnung nach Perioden" tabIndex={0} className="@container mt-4 max-h-[75vh] overflow-auto rounded-xl border border-slate-200 bg-white shadow-sm">
        <table className="w-max min-w-full border-separate border-spacing-0 text-sm">
          <thead className="sticky top-0 z-20 text-xs text-slate-600">
            <tr>
              <th scope="col" rowSpan={3} className={`${headClass} sticky left-0 z-30 min-w-64 border-l-0 text-left align-bottom`}>Konto</th>
              {years.map((year) => {
                const open = openYears.has(year.key);
                return <th key={year.key} scope="colgroup" colSpan={yearSpan(year)} rowSpan={open ? 1 : 3} className={`${open ? headClass : sumHead} ${open ? "text-left" : "text-right align-bottom"}`}>
                  <Toggle open={open} onClick={() => toggle(setOpenYears, year.key)} label={`Jahr ${year.key}`}>{year.key}</Toggle>
                </th>;
              })}
              {showTotal && <th scope="col" rowSpan={3} className={`${sumHead} text-right align-bottom`}>Gesamt</th>}
            </tr>
            <tr>
              {years.filter((year) => openYears.has(year.key)).map((year) => <Fragment key={year.key}>
                {year.months.map((month) => {
                  const open = openMonths.has(month.key);
                  return <th key={month.key} scope="colgroup" colSpan={monthSpan(month)} rowSpan={open ? 1 : 2} className={`${headClass} ${open ? "text-left" : "text-right align-bottom"}`}>
                    <Toggle open={open} onClick={() => toggle(setOpenMonths, month.key)} label={`${monthName.format(utc(month.key + "-01"))} ${year.key}`}>{monthName.format(utc(month.key + "-01"))}</Toggle>
                  </th>;
                })}
                <th scope="col" rowSpan={2} className={`${sumHead} text-right align-bottom`}>Σ {year.key}</th>
              </Fragment>)}
            </tr>
            <tr>
              {years.filter((year) => openYears.has(year.key)).flatMap((year) => year.months.filter((month) => openMonths.has(month.key)).map((month) => <Fragment key={month.key}>
                {month.days.map((day) => {
                  const weekend = [0, 6].includes(utc(day).getUTCDay());
                  return <th key={day} scope="col" title={fullDay.format(utc(day))} className={`${headClass} min-w-20 text-right ${weekend ? "text-slate-400" : ""}`}>{Number(day.slice(8))}.</th>;
                })}
                <th scope="col" className={`${sumHead} text-right`}>Σ {monthName.format(utc(month.key + "-01"))}</th>
              </Fragment>))}
            </tr>
          </thead>
          <tbody>
            {SECTIONS.map((section) => {
              const open = !closedRows.has(section.type);
              const rows = open ? accountRows(section.type, 1) : [];
              return <Fragment key={section.type}>
                <tr className="bg-slate-50">
                  <th scope="row" className="sticky left-0 z-10 border-t border-slate-200 bg-slate-50 px-3 py-2 text-left font-semibold">
                    <Toggle open={open} onClick={() => toggle(setClosedRows, section.type)} label={section.label}>{section.label}</Toggle>
                  </th>
                  {cells(section.type, true, { types: [section.type] })}
                </tr>
                {rows}
                {open && rows.length === 0 && <tr><td colSpan={columns.length + 1} className="p-0 text-slate-500">
                  <div className="sticky left-0 w-[100cqw] px-3 py-2 text-center">
                    {accounts.some((account) => account.type === section.type) ? "Keine Buchungen im Zeitraum." : "Noch keine Konten dieses Typs angelegt."}
                  </div>
                </td></tr>}
              </Fragment>;
            })}
          </tbody>
          <tfoot>
            <tr className="bg-slate-100">
              <th scope="row" className="sticky left-0 z-10 border-t-2 border-slate-300 bg-slate-100 px-3 py-2.5 text-left font-semibold">Ergebnis <span className="font-normal text-slate-500">(Erträge − Aufwendungen, {currency})</span></th>
              {columns.map((column) => {
                const cents = sums.get(RESULT)?.get(column.key) ?? 0;
                const open = () => {
                  const [start, end] = period(column);
                  router.push(reportLinesHref({ report: "income", types: ["INCOME", "EXPENSES"], from: start, to: end, project, back }));
                };
                return <td key={column.kind + column.key} onDoubleClick={open} title="Doppelklick: Buchungszeilen anzeigen" className={`cursor-pointer select-none whitespace-nowrap border-l border-t-2 border-slate-200 border-t-slate-300 px-3 py-2.5 text-right font-semibold tabular-nums ${cents < 0 ? "text-red-700" : cents > 0 ? "text-emerald-700" : "text-slate-400"}`}>
                  {number.format(cents / 100)}
                </td>;
              })}
            </tr>
          </tfoot>
        </table>
      </div>
    </section>
  );
}
