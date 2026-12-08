"use client";

import { Fragment, useMemo, useState, type ReactNode } from "react";
import type { StatementAccount, StatementValue } from "@/lib/income-statement";

type Section = "INCOME" | "EXPENSES";
const SECTIONS: { type: Section; label: string }[] = [
  { type: "INCOME", label: "Erträge" },
  { type: "EXPENSES", label: "Aufwendungen" },
];
const RESULT = "RESULT";

type Month = { key: string; days: string[] };
type Year = { key: string; months: Month[] };
type Column = { key: string; kind: "year" | "month" | "day" | "yearTotal" | "monthTotal" | "total" };

const monthName = new Intl.DateTimeFormat("de-DE", { month: "short", timeZone: "UTC" });
const fullDay = new Intl.DateTimeFormat("de-DE", { weekday: "short", day: "numeric", month: "long", year: "numeric", timeZone: "UTC" });
const utc = (day: string) => new Date(day + "T00:00:00Z");

function buildPeriods(from: string, to: string): Year[] {
  const years: Year[] = [];
  for (let date = utc(from); date <= utc(to); date = new Date(date.getTime() + 86400000)) {
    const day = date.toISOString().slice(0, 10);
    let year = years.at(-1);
    if (year?.key !== day.slice(0, 4)) years.push(year = { key: day.slice(0, 4), months: [] });
    let month = year.months.at(-1);
    if (month?.key !== day.slice(0, 7)) year.months.push(month = { key: day.slice(0, 7), days: [] });
    month.days.push(day);
  }
  return years;
}

/** Sums per row id (account, section, result) and period key ("all", "2026", "2026-03", "2026-03-05"). */
function aggregate(accounts: StatementAccount[], values: StatementValue[]) {
  const byId = new Map(accounts.map((account) => [account.id, account]));
  const sums = new Map<string, Map<string, number>>();
  const filled = new Set<string>();
  const add = (id: string, keys: string[], cents: number) => {
    let map = sums.get(id);
    if (!map) sums.set(id, map = new Map());
    for (const key of keys) map.set(key, (map.get(key) ?? 0) + cents);
  };
  for (const value of values) {
    const keys = ["all", value.day.slice(0, 4), value.day.slice(0, 7), value.day];
    const account = byId.get(value.accountId);
    if (!account) continue;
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
  return { sums, filled };
}

function Toggle({ open, onClick, label, children }: { open: boolean; onClick: () => void; label: string; children: ReactNode }) {
  return <button type="button" onClick={onClick} aria-expanded={open} aria-label={`${label} ${open ? "zuklappen" : "aufklappen"}`}
    className="inline-flex items-center gap-1 rounded px-1 hover:bg-slate-200 focus-visible:outline-2 focus-visible:outline-emerald-700">
    <span aria-hidden="true" className="inline-block w-3 text-slate-500">{open ? "▾" : "▸"}</span>{children}
  </button>;
}

export function IncomeStatementTable({ from, to, currency, accounts, values }: {
  from: string; to: string; currency: string; accounts: StatementAccount[]; values: StatementValue[];
}) {
  const years = useMemo(() => buildPeriods(from, to), [from, to]);
  const { sums, filled } = useMemo(() => aggregate(accounts, values), [accounts, values]);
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

  function cells(id: string, strong: boolean) {
    const map = sums.get(id);
    return columns.map((column) => {
      const cents = map?.get(column.key);
      const weekend = column.kind === "day" && [0, 6].includes(utc(column.key).getUTCDay());
      return <td key={column.kind + column.key} className={`whitespace-nowrap border-l border-t border-slate-100 px-3 py-1.5 text-right tabular-nums ${isSum(column) ? "bg-slate-50" : weekend ? "bg-slate-50/60" : ""} ${strong ? "font-semibold" : ""} ${cents !== undefined && cents < 0 ? "text-red-700" : ""}`}>
        {cents === undefined ? <span className="text-slate-300">–</span> : number.format(cents / 100)}
      </td>;
    });
  }

  function accountRows(parent: string, depth: number): ReactNode[] {
    return (children.get(parent) ?? []).flatMap((account) => {
      if (onlyFilled && !filled.has(account.id)) return [];
      const kids = (children.get(account.id) ?? []).filter((child) => !onlyFilled || filled.has(child.id));
      const open = !closedRows.has(account.id);
      return [
        <tr key={account.id} className="hover:bg-emerald-50/40">
          <th scope="row" className="sticky left-0 z-10 max-w-80 border-t border-slate-100 bg-white px-3 py-1.5 text-left font-normal" style={{ paddingLeft: `${0.75 + depth * 1.25}rem` }}>
            {kids.length
              ? <Toggle open={open} onClick={() => toggle(setClosedRows, account.id)} label={account.name}><span className="font-medium">{account.name}</span></Toggle>
              : <span className="pl-5">{account.name}</span>}
            {account.isArchived && <span className="ml-2 text-xs text-slate-400">archiviert</span>}
          </th>
          {cells(account.id, kids.length > 0)}
        </tr>,
        ...(open && kids.length ? accountRows(account.id, depth + 1) : []),
      ];
    });
  }

  const withChildren = accounts.filter((account) => children.has(account.id)).map((account) => account.id);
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
          <button type="button" className={toolbarButton} onClick={() => setClosedRows(new Set(withChildren))}>Alle zuklappen</button>
        </div>
        <div className="flex flex-wrap items-center gap-2">
          <span className="text-slate-500">Spalten:</span>
          <button type="button" className={toolbarButton} onClick={() => { setOpenYears(new Set()); setOpenMonths(new Set()); }}>Jahre</button>
          <button type="button" className={toolbarButton} onClick={() => { setOpenYears(new Set(years.map((year) => year.key))); setOpenMonths(new Set()); }}>Monate</button>
        </div>
      </div>

      <div role="region" aria-label="Erfolgsrechnung nach Perioden" tabIndex={0} className="mt-4 max-h-[75vh] overflow-auto rounded-xl border border-slate-200 bg-white shadow-sm">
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
                  {cells(section.type, true)}
                </tr>
                {rows}
                {open && rows.length === 0 && <tr><td colSpan={columns.length + 1} className="px-8 py-2 text-slate-500">
                  {accounts.some((account) => account.type === section.type) ? "Keine Buchungen im Zeitraum." : "Noch keine Konten dieses Typs angelegt."}
                </td></tr>}
              </Fragment>;
            })}
          </tbody>
          <tfoot>
            <tr className="bg-slate-100">
              <th scope="row" className="sticky left-0 z-10 border-t-2 border-slate-300 bg-slate-100 px-3 py-2.5 text-left font-semibold">Ergebnis <span className="font-normal text-slate-500">(Erträge − Aufwendungen, {currency})</span></th>
              {columns.map((column) => {
                const cents = sums.get(RESULT)?.get(column.key) ?? 0;
                return <td key={column.kind + column.key} className={`whitespace-nowrap border-l border-t-2 border-slate-200 border-t-slate-300 px-3 py-2.5 text-right font-semibold tabular-nums ${cents < 0 ? "text-red-700" : cents > 0 ? "text-emerald-700" : "text-slate-400"}`}>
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
