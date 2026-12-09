"use client";

import { Fragment, useMemo, useState, type ReactNode } from "react";
import { useRouter } from "next/navigation";
import type { BalanceAccount, BalancePartner, BalanceSheetType, BalanceValue, CapitalValue } from "@/lib/balance-sheet";
import { bookingAccountTypeLabels } from "@/lib/booking-account-types";
import { Toggle } from "@/components/report-toggle";
import { reportLinesHref } from "@/lib/report-lines-href";
import { buildPeriods, fullDay, isWeekend, monthName, utc, type Year } from "@/lib/report-periods";

const ASSET_TYPES = ["LIQUID_ASSETS", "RECEIVABLES", "PREPAYMENTS", "OTHER_CURRENT_ASSETS", "NON_CURRENT_ASSETS"] as const;
const ASSETS = "ASSETS";
const RESULT = "RESULT";
const CAPITAL = "CAPITAL";
const NET = "NET";
const DIFF = "DIFF";
const NO_PARTNER = "-";
const partnerRow = (accountId: string, partnerId: string) => `p:${accountId}:${partnerId}`;

/** A column shows the balance at the end of its last day (end); the opening column the balance before the range. */
type Column = { key: string; kind: "opening" | "year" | "month" | "day"; end: string | null };
type Series = { opening: number | null; days: string[]; prefix: number[] };
/** What a double click on a cell of the row lists: an account (with sub-accounts) or types, optionally one partner (null: without partner). */
type Drill = { account?: string; types?: readonly string[]; partner?: string | null };

const shortDay = new Intl.DateTimeFormat("de-DE", { dateStyle: "medium", timeZone: "UTC" });
const lastDay = (days: string[]) => days[days.length - 1];
const yearEnd = (year: Year) => lastDay(year.months[year.months.length - 1].days);

/**
 * Per row id (account, partner row, type, section, result, net, diff) the opening balance and
 * the daily changes inside the range as prefix sums, so any period end is one binary search.
 */
function aggregate(accounts: BalanceAccount[], values: BalanceValue[], capital: CapitalValue[] | null) {
  const byId = new Map(accounts.map((account) => [account.id, account]));
  const raw = new Map<string, { opening: number | null; days: Map<string, number> }>();
  const filled = new Set<string>();
  const partnersOf = new Map<string, Set<string>>();
  const add = (id: string, day: string | null, cents: number) => {
    let entry = raw.get(id);
    if (!entry) raw.set(id, entry = { opening: null, days: new Map() });
    if (day === null) entry.opening = (entry.opening ?? 0) + cents;
    else entry.days.set(day, (entry.days.get(day) ?? 0) + cents);
  };
  for (const value of values) {
    if (value.accountId === null) {
      // The result is part of equity: it counts against the difference, not towards net worth.
      add(RESULT, value.day, value.cents);
      add("EQUITY", value.day, value.cents);
      add(DIFF, value.day, -value.cents);
      filled.add(RESULT);
      continue;
    }
    const account = byId.get(value.accountId);
    if (!account) continue;
    const partner = value.partnerId ?? NO_PARTNER;
    add(partnerRow(account.id, partner), value.day, value.cents);
    partnersOf.set(account.id, (partnersOf.get(account.id) ?? new Set()).add(partner));
    const seen = new Set<string>();
    for (let current: BalanceAccount | undefined = account; current && !seen.has(current.id); current = current.parentId ? byId.get(current.parentId) : undefined) {
      seen.add(current.id);
      add(current.id, value.day, value.cents);
      filled.add(current.id);
    }
    const isAsset = (ASSET_TYPES as readonly string[]).includes(account.type);
    add(account.type, value.day, value.cents);
    if (isAsset) add(ASSETS, value.day, value.cents);
    // Net worth = assets − liabilities; the difference to equity shows unbalanced journals.
    if (account.type !== "EQUITY") add(NET, value.day, isAsset ? value.cents : -value.cents);
    add(DIFF, value.day, account.type === "LIABILITIES" || account.type === "EQUITY" ? -value.cents : value.cents);
    filled.add(account.type);
  }
  // Derived capital of a project: equity like the result, closing the gap to the private side.
  for (const value of capital ?? []) {
    add(CAPITAL, value.day, value.cents);
    add("EQUITY", value.day, value.cents);
    add(DIFF, value.day, -value.cents);
    filled.add(CAPITAL);
  }
  const series = new Map<string, Series>();
  for (const [id, entry] of raw) {
    const days = [...entry.days.keys()].sort();
    let running = 0;
    series.set(id, { opening: entry.opening, days, prefix: days.map((day) => (running += entry.days.get(day)!)) });
  }
  return { series, filled, partnersOf };
}

/** Balance of a row at the end of day end (null: before the range); undefined when nothing was booked yet. */
function balanceAt(series: Series | undefined, end: string | null) {
  if (!series) return undefined;
  let low = 0;
  let high = end === null ? 0 : series.days.length;
  while (low < high) {
    const middle = (low + high) >> 1;
    if (series.days[middle] <= end!) low = middle + 1;
    else high = middle;
  }
  if (low === 0 && series.opening === null) return undefined;
  return (series.opening ?? 0) + (low > 0 ? series.prefix[low - 1] : 0);
}

export function BalanceSheetTable({ from, to, currency, accounts, partners, values, capital = null, project, back }: {
  from: string; to: string; currency: string; accounts: BalanceAccount[]; partners: BalancePartner[]; values: BalanceValue[];
  /** Selected project filter and the URL of this report, for the drill-down to the journal lines. */
  project: string | null; back: string;
  /** Set for the balance sheet of a project: its derived capital (Einlagen − Entnahmen). */
  capital?: CapitalValue[] | null;
}) {
  const router = useRouter();
  const years = useMemo(() => buildPeriods(from, to), [from, to]);
  const { series, filled, partnersOf } = useMemo(() => aggregate(accounts, values, capital), [accounts, values, capital]);
  const partnerNames = useMemo(() => new Map(partners.map((partner) => [partner.id, partner.name])), [partners]);
  const children = useMemo(() => {
    const ids = new Set(accounts.map((account) => account.id));
    const map = new Map<string, BalanceAccount[]>();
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
  const opening = shortDay.format(new Date(utc(from).getTime() - 86400000));

  const columns: Column[] = [{ key: "opening", kind: "opening", end: null }];
  for (const year of years) {
    if (!openYears.has(year.key)) { columns.push({ key: year.key, kind: "year", end: yearEnd(year) }); continue; }
    for (const month of year.months) {
      if (!openMonths.has(month.key)) { columns.push({ key: month.key, kind: "month", end: lastDay(month.days) }); continue; }
      for (const day of month.days) columns.push({ key: day, kind: "day", end: day });
    }
  }
  const monthSpan = (month: Year["months"][number]) => (openMonths.has(month.key) ? month.days.length : 1);
  const yearSpan = (year: Year) => (openYears.has(year.key) ? year.months.reduce((sum, month) => sum + monthSpan(month), 0) : 1);
  const stand = (end: string | null) => `Stand am ${end === null ? opening : shortDay.format(utc(end))}`;

  const headClass = "border-b border-l border-slate-200 bg-slate-100 px-3 py-2 font-medium whitespace-nowrap";
  const sumHead = `${headClass} bg-slate-200/70`;

  const dayBefore = new Date(utc(from).getTime() - 86400000).toISOString().slice(0, 10);

  function cells(id: string, strong: boolean, drill?: Drill) {
    const row = series.get(id);
    return columns.map((column) => {
      const cents = balanceAt(row, column.end);
      const weekend = column.kind === "day" && isWeekend(column.key);
      // A balance holds every line up to the end of its column.
      const open = drill && cents !== undefined
        ? () => router.push(reportLinesHref({ report: "balance", ...drill, from: null, to: column.end ?? dayBefore, project, back }))
        : undefined;
      return <td key={column.kind + column.key} onDoubleClick={open} title={open ? "Doppelklick: Buchungszeilen anzeigen" : undefined}
        className={`whitespace-nowrap border-l border-t border-slate-100 px-3 py-1.5 text-right tabular-nums select-none ${open ? "cursor-pointer" : ""} ${column.kind === "opening" || column.kind === "year" ? "bg-slate-50" : weekend ? "bg-slate-50/60" : ""} ${strong ? "font-semibold" : ""} ${cents !== undefined && cents < 0 ? "text-red-700" : ""}`}>
        {cents === undefined ? <span className="text-slate-300">–</span> : number.format(cents / 100)}
      </td>;
    });
  }

  const labelCell = (depth: number, content: ReactNode, className = "font-normal") =>
    <th scope="row" className={`sticky left-0 z-10 max-w-80 border-t border-slate-100 bg-white px-3 py-1.5 text-left ${className}`} style={{ paddingLeft: `${0.75 + depth * 1.25}rem` }}>{content}</th>;

  function partnerRows(account: BalanceAccount, depth: number): ReactNode[] {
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

  function groupRow(id: string, label: string, depth: number, rows: () => ReactNode[], empty: string, drill?: Drill) {
    const open = !closedRows.has(id);
    const content = open ? rows() : [];
    return <Fragment key={id}>
      <tr className="bg-slate-50">
        <th scope="row" className={`sticky left-0 z-10 border-t border-slate-200 bg-slate-50 px-3 py-2 text-left ${depth === 0 ? "font-semibold" : "font-medium"}`} style={{ paddingLeft: `${0.75 + depth * 1.25}rem` }}>
          <Toggle open={open} onClick={() => toggle(setClosedRows, id)} label={label}>{label}</Toggle>
        </th>
        {cells(id, true, drill)}
      </tr>
      {content}
      {open && content.length === 0 && <tr><td colSpan={columns.length + 1} className="p-0 text-slate-500">
        <div className="sticky left-0 w-[100cqw] px-3 py-2 text-center">{empty}</div>
      </td></tr>}
    </Fragment>;
  }

  const emptyText = (type: BalanceSheetType) =>
    accounts.some((account) => account.type === type) ? "Keine Buchungen bis zum Stichtag." : "Noch keine Konten dieses Typs angelegt.";
  const visibleTypes = ASSET_TYPES.filter((type) => !onlyFilled || filled.has(type));

  const withChildren = [ASSETS, ...ASSET_TYPES, "LIABILITIES", "EQUITY", ...accounts.filter((account) => children.has(account.id)).map((account) => account.id)];
  const allPartners = accounts.filter((account) => hasPartners(account.id)).map((account) => account.id);
  const toolbarButton = "rounded-lg border border-slate-300 bg-white px-3 py-1.5 hover:bg-slate-50";
  const showDiff = columns.some((column) => (balanceAt(series.get(DIFF), column.end) ?? 0) !== 0);

  function footRow(id: string, label: ReactNode, tone: "net" | "diff") {
    return <tr className={tone === "net" ? "bg-slate-100" : "bg-amber-50"}>
      <th scope="row" className={`sticky left-0 z-10 border-t-2 border-slate-300 px-3 py-2.5 text-left font-semibold ${tone === "net" ? "bg-slate-100" : "bg-amber-50 text-amber-900"}`}>{label}</th>
      {columns.map((column) => {
        const cents = balanceAt(series.get(id), column.end) ?? 0;
        const color = tone === "diff" ? (cents !== 0 ? "text-amber-900" : "text-slate-400") : cents < 0 ? "text-red-700" : cents > 0 ? "text-emerald-700" : "text-slate-400";
        return <td key={column.kind + column.key} className={`whitespace-nowrap border-l border-t-2 border-slate-200 border-t-slate-300 px-3 py-2.5 text-right font-semibold tabular-nums ${color}`}>
          {number.format(cents / 100)}
        </td>;
      })}
    </tr>;
  }

  return (
    <section aria-label="Vermögensaufstellung" className="mt-6">
      <div className="flex flex-wrap items-center gap-x-6 gap-y-3 text-sm">
        <label className="inline-flex items-center gap-2">
          <input type="checkbox" checked={onlyFilled} onChange={(event) => setOnlyFilled(event.target.checked)} className="size-4 accent-emerald-700" />
          Nur Konten mit Buchungen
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

      <div role="region" aria-label="Vermögensaufstellung nach Stichtagen" tabIndex={0} className="@container mt-4 max-h-[75vh] overflow-auto rounded-xl border border-slate-200 bg-white shadow-sm">
        <table className="w-max min-w-full border-separate border-spacing-0 text-sm">
          <thead className="sticky top-0 z-20 text-xs text-slate-600">
            <tr>
              <th scope="col" rowSpan={3} className={`${headClass} sticky left-0 z-30 min-w-64 border-l-0 text-left align-bottom`}>Konto</th>
              <th scope="col" rowSpan={3} title={stand(null)} className={`${sumHead} text-right align-bottom`}>Vortrag<br /><span className="font-normal">{opening}</span></th>
              {years.map((year) => {
                const open = openYears.has(year.key);
                const end = yearEnd(year);
                return <th key={year.key} scope="colgroup" colSpan={yearSpan(year)} rowSpan={open ? 1 : 3} title={open ? undefined : stand(end)} className={`${open ? headClass : sumHead} ${open ? "text-left" : "text-right align-bottom"}`}>
                  <Toggle open={open} onClick={() => toggle(setOpenYears, year.key)} label={`Jahr ${year.key}`}>{year.key}</Toggle>
                </th>;
              })}
            </tr>
            <tr>
              {years.filter((year) => openYears.has(year.key)).map((year) => <Fragment key={year.key}>
                {year.months.map((month) => {
                  const open = openMonths.has(month.key);
                  const name = monthName.format(utc(month.key + "-01"));
                  return <th key={month.key} scope="colgroup" colSpan={monthSpan(month)} rowSpan={open ? 1 : 2} title={open ? undefined : stand(lastDay(month.days))} className={`${headClass} ${open ? "text-left" : "text-right align-bottom"}`}>
                    <Toggle open={open} onClick={() => toggle(setOpenMonths, month.key)} label={`${name} ${year.key}`}>{name}</Toggle>
                  </th>;
                })}
              </Fragment>)}
            </tr>
            <tr>
              {years.filter((year) => openYears.has(year.key)).flatMap((year) => year.months.filter((month) => openMonths.has(month.key)).map((month) => <Fragment key={month.key}>
                {month.days.map((day) => <th key={day} scope="col" title={fullDay.format(utc(day))} className={`${headClass} min-w-20 text-right ${isWeekend(day) ? "text-slate-400" : ""}`}>{Number(day.slice(8))}.</th>)}
              </Fragment>))}
            </tr>
          </thead>
          <tbody>
            {groupRow(ASSETS, "Vermögen", 0, () => visibleTypes.map((type) =>
              groupRow(type, bookingAccountTypeLabels[type], 1, () => accountRows(type, 2), emptyText(type), { types: [type] })), "Keine Buchungen bis zum Stichtag.", { types: ASSET_TYPES })}
            {groupRow("LIABILITIES", "Verbindlichkeiten", 0, () => accountRows("LIABILITIES", 1), emptyText("LIABILITIES"), { types: ["LIABILITIES"] })}
            {groupRow("EQUITY", "Eigenkapital", 0, () => [
              ...accountRows("EQUITY", 1),
              ...(!onlyFilled || filled.has(RESULT) ? [<tr key={RESULT} className="hover:bg-emerald-50/40">
                {labelCell(1, <span className="pl-5">Kumuliertes Ergebnis <span className="text-slate-500">(Erträge − Aufwendungen)</span></span>)}
                {cells(RESULT, false, { types: ["INCOME", "EXPENSES"] })}
              </tr>] : []),
              ...(capital && (!onlyFilled || filled.has(CAPITAL)) ? [<tr key={CAPITAL} className="hover:bg-emerald-50/40">
                {labelCell(1, <span className="pl-5" title="Saldo aller Projektbuchungen: Geld, das aus deinen übrigen Finanzen in das Projekt geflossen ist (positiv) oder aus ihm entnommen wurde (negativ).">
                  Kapitaleinsatz <span className="text-slate-500">(Einlagen − Entnahmen, berechnet)</span>
                </span>)}
                {cells(CAPITAL, false)}
              </tr>] : []),
            ], "Noch kein Eigenkapital gebucht.", capital ? undefined : { types: ["EQUITY", "INCOME", "EXPENSES"] })}
          </tbody>
          <tfoot>
            {footRow(NET, <>Nettovermögen <span className="font-normal text-slate-500">(Vermögen − Verbindlichkeiten, {currency})</span></>, "net")}
            {showDiff && footRow(DIFF, <>Nicht ausgeglichen <span className="font-normal">(Nettovermögen − Eigenkapital)</span></>, "diff")}
          </tfoot>
        </table>
      </div>
    </section>
  );
}
