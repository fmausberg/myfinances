"use client";

import { useRouter } from "next/navigation";
import { useEffect, useRef, useState, useTransition } from "react";
import {
  BOOKING_STATUSES, BOOKING_STATUS_LABELS, PAGE_SIZES, parseFilterAmount, transactionsHref,
  type BookingStatus, type TransactionFilters,
} from "@/lib/transaction-filters";

const input = "w-full min-w-0 rounded-md border bg-white px-2 py-1 text-xs font-normal text-slate-900 outline-none focus:border-emerald-600 focus:ring-2 focus:ring-emerald-100";
const valid = "border-slate-300";
const invalid = "border-red-400 bg-red-50";

/**
 * Second header row with one filter per column. Every change is written to the URL
 * (text fields debounced) and resets to page 1; the server applies the filters.
 */
export function TransactionFilterRow({ bucket, filters, size }: { bucket: string; filters: TransactionFilters; size: number }) {
  const router = useRouter();
  const [, startTransition] = useTransition();
  const [values, setValues] = useState(filters);
  // Adopt filters that changed from outside (reset link, back button), but not
  // the echo of our own navigation, which would drop keystrokes typed meanwhile.
  const incoming = transactionsHref(bucket, filters, size);
  const [seen, setSeen] = useState(incoming);
  const [pushed, setPushed] = useState(incoming);
  if (incoming !== seen) {
    setSeen(incoming);
    if (incoming !== pushed) { setValues(filters); setPushed(incoming); }
  }

  const timer = useRef<ReturnType<typeof setTimeout>>(undefined);
  useEffect(() => () => clearTimeout(timer.current), []);
  function update(patch: Partial<TransactionFilters>, delay = 0) {
    const next = { ...values, ...patch };
    setValues(next);
    clearTimeout(timer.current);
    timer.current = setTimeout(() => {
      const href = transactionsHref(bucket, next, size);
      if (href === pushed) return;
      setPushed(href);
      startTransition(() => router.replace(href, { scroll: false }));
    }, delay);
  }
  const amountClass = (value: string) => `${input} text-right ${value.trim() && !parseFilterAmount(value) ? invalid : valid}`;

  return (
    <tr className="border-t border-slate-200 align-top">
      <th scope="col" className="px-4 pb-2 pt-1 font-normal">
        <div className="flex w-32 flex-col gap-1">
          <input type="date" aria-label="Datum von" title="von" value={values.from} max={values.to || undefined}
            onChange={(event) => update({ from: event.target.value })} className={`${input} ${valid}`} />
          <input type="date" aria-label="Datum bis" title="bis" value={values.to} min={values.from || undefined}
            onChange={(event) => update({ to: event.target.value })} className={`${input} ${valid}`} />
        </div>
      </th>
      <th scope="col" className="px-4 pb-2 pt-1 font-normal">
        <input type="search" aria-label="Partner filtern" placeholder="Suchen…" value={values.partner}
          onChange={(event) => update({ partner: event.target.value }, 400)} className={`${input} ${valid}`} />
      </th>
      <th scope="col" className="px-4 pb-2 pt-1 font-normal">
        <input type="search" aria-label="Verwendungszweck filtern" placeholder="Suchen…" value={values.q}
          onChange={(event) => update({ q: event.target.value }, 400)} className={`${input} ${valid}`} />
      </th>
      <th scope="col" className="px-4 pb-2 pt-1 font-normal">
        <div className="ml-auto flex w-24 flex-col gap-1">
          <input inputMode="decimal" aria-label="Betrag von" placeholder="min" value={values.min}
            onChange={(event) => update({ min: event.target.value }, 500)} className={amountClass(values.min)} />
          <input inputMode="decimal" aria-label="Betrag bis" placeholder="max" value={values.max}
            onChange={(event) => update({ max: event.target.value }, 500)} className={amountClass(values.max)} />
        </div>
      </th>
      <th scope="col" className="px-4 pb-2 pt-1"><span className="sr-only">Kein Filter</span></th>
      <th scope="col" className="px-4 pb-2 pt-1 text-right font-normal">
        <StatusFilter value={values.status} onChange={(status) => update({ status })} />
      </th>
    </tr>
  );
}

function StatusFilter({ value, onChange }: { value: BookingStatus[]; onChange: (value: BookingStatus[]) => void }) {
  const ref = useRef<HTMLDetailsElement>(null);
  useEffect(() => {
    const close = (event: PointerEvent) => {
      if (ref.current?.open && !ref.current.contains(event.target as Node)) ref.current.open = false;
    };
    document.addEventListener("pointerdown", close);
    return () => document.removeEventListener("pointerdown", close);
  }, []);
  const toggle = (status: BookingStatus) =>
    onChange(BOOKING_STATUSES.filter((item) => item === status ? !value.includes(item) : value.includes(item)));
  const summary = value.length === 0 ? "Alle" : value.length === 1 ? BOOKING_STATUS_LABELS[value[0]] : `${value.length} gewählt`;
  return (
    <details ref={ref} className="relative inline-block text-left">
      <summary className={`cursor-pointer list-none whitespace-nowrap rounded-md border px-2 py-1 text-xs ${value.length ? "border-emerald-600 bg-emerald-50 text-emerald-800" : "border-slate-300 bg-white text-slate-700"}`}>
        {summary} ▾
      </summary>
      <div className="absolute right-0 z-10 mt-1 w-40 rounded-lg border border-slate-200 bg-white p-1 shadow-lg">
        {BOOKING_STATUSES.map((status) => (
          <label key={status} className="flex cursor-pointer items-center gap-2 rounded px-2 py-1.5 text-xs text-slate-800 hover:bg-slate-50">
            <input type="checkbox" checked={value.includes(status)} onChange={() => toggle(status)} className="accent-emerald-700" />
            {BOOKING_STATUS_LABELS[status]}
          </label>
        ))}
      </div>
    </details>
  );
}

export function PageSizeSelect({ bucket, filters, size }: { bucket: string; filters: TransactionFilters; size: number }) {
  const router = useRouter();
  const [pending, startTransition] = useTransition();
  return (
    <label className="flex items-center gap-2 text-slate-500">
      Pro Seite
      <select value={size} aria-busy={pending} onChange={(event) => startTransition(() => router.push(transactionsHref(bucket, filters, Number(event.target.value))))}
        className="rounded-md border border-slate-300 bg-white px-2 py-1 text-sm text-slate-900 outline-none focus:border-emerald-600 focus:ring-2 focus:ring-emerald-100">
        {PAGE_SIZES.map((option) => <option key={option} value={option}>{option}</option>)}
      </select>
    </label>
  );
}
