"use client";

import Link from "next/link";
import { useRouter } from "next/navigation";
import type { MouseEvent, ReactNode } from "react";
import { BookButton, type JournalState } from "./book-button";

export type TransactionRow = {
  id: string;
  amount: string;
  occurredAt: string;
  description: string | null;
  counterpartyName: string | null;
  /** Entered by hand (source MANUAL), editable on the detail page. */
  manual: boolean;
  /** Manual booking in a bucket with imports that is not yet merged with its bank row (Abgleich). */
  unconfirmed: boolean;
  /** Bucket balance after this booking (running balance). */
  balanceAfter: string;
  /** Set when this row is the adjustment booking of a balance checkpoint. */
  checkpoint: { balance: string; note: string | null; opening: boolean } | null;
  /** Journal (Buchungssatz) of this transaction, if one was started. */
  journal: JournalState;
};

const day = new Intl.DateTimeFormat("de-DE", { dateStyle: "medium", timeZone: "UTC" });

export function TransactionTable({ rows, currency, filterRow, empty }: { rows: TransactionRow[]; currency: string; filterRow?: ReactNode; empty?: ReactNode }) {
  const router = useRouter();
  const money = new Intl.NumberFormat("de-DE", { style: "currency", currency });
  const signed = new Intl.NumberFormat("de-DE", { style: "currency", currency, signDisplay: "exceptZero" });
  return (
    <div role="region" aria-label="Transaktionen" tabIndex={0} className="mt-8 overflow-x-auto rounded-xl border border-slate-200 bg-white shadow-sm">
      <table className="w-full text-sm">
        <thead className="bg-slate-50 text-left text-xs text-slate-500">
          <tr>{["Datum", "Partner", "Verwendungszweck", "Betrag", "Kontostand", "Buchung"].map((label) => <th scope="col" key={label} className={`px-4 py-3 font-medium ${label === "Betrag" || label === "Kontostand" || label === "Buchung" ? "text-right" : ""}`}>{label}</th>)}</tr>
          {filterRow}
        </thead>
        <tbody>{rows.length === 0 && empty && <tr className="border-t border-slate-100"><td colSpan={6} className="px-4 py-10 text-center text-slate-600">{empty}</td></tr>}{rows.map((row) => {
          const href = `/transactions/${row.id}`;
          const amount = Number(row.amount);
          // Behave like a link: Ctrl/Cmd-click and middle-click open a new tab, Shift-click a new window.
          const open = (event: MouseEvent) => {
            if ((event.target as HTMLElement).closest("a, button, input, label, summary")) return;
            if (window.getSelection()?.toString()) return; // the user selected text, e.g. to copy it
            if (event.button === 1 || event.ctrlKey || event.metaKey) window.open(href, "_blank", "noopener");
            else if (event.shiftKey) window.open(href, "_blank", "noopener,popup");
            else if (event.button === 0) router.push(href);
          };
          // Stops the browser's autoscroll so middle-click can open the row.
          const preventAutoscroll = (event: MouseEvent) => { if (event.button === 1) event.preventDefault(); };
          // Balanced checkpoints (difference 0) have nothing to book.
          const book = <td className="whitespace-nowrap px-4 py-2 text-right">{(amount !== 0 || row.journal) && <BookButton transactionId={row.id} journal={row.journal} />}</td>;
          const date = <Link href={href} className="hover:underline focus-visible:outline-emerald-700">{day.format(new Date(row.occurredAt))}</Link>;

          if (row.checkpoint) {
            // The first checkpoint's adjustment is the opening balance, not a difference.
            const opening = row.checkpoint.opening;
            const balanced = amount === 0;
            const tone = opening ? "bg-sky-50 hover:bg-sky-100/70" : balanced ? "bg-emerald-50/70 hover:bg-emerald-100/60" : "bg-amber-50 hover:bg-amber-100/70";
            return <tr key={row.id} onClick={open} onAuxClick={open} onMouseDown={preventAutoscroll} className={`cursor-pointer border-t border-slate-200 align-top ${tone}`}>
              <td className="whitespace-nowrap px-4 py-2.5 font-medium">{date}</td>
              <td className="px-4 py-2.5 font-medium" colSpan={2}>
                {opening
                  ? <>Anfangsbestand <span className="font-normal text-slate-600">· berechnet aus Saldo {money.format(Number(row.checkpoint.balance))}</span></>
                  : <>{balanced ? "✓ " : "⚠ "}Saldo {money.format(Number(row.checkpoint.balance))} <span className="font-normal text-slate-600">· {balanced ? "stimmt" : "Differenz gebucht"}</span></>}
                {row.checkpoint.note && <span className="block text-xs font-normal text-slate-500">{row.checkpoint.note}</span>}
              </td>
              <td className={`whitespace-nowrap px-4 py-2.5 text-right font-medium tabular-nums ${balanced ? "text-slate-400" : amount < 0 ? "text-red-700" : "text-emerald-700"}`}>{signed.format(amount)}</td>
              <td className="whitespace-nowrap px-4 py-2.5 text-right font-semibold tabular-nums">{money.format(Number(row.balanceAfter))}</td>
              {book}
            </tr>;
          }

          // The whole row navigates on click; the date link keeps it keyboard-accessible.
          return <tr key={row.id} onClick={open} onAuxClick={open} onMouseDown={preventAutoscroll} className="cursor-pointer border-t border-slate-100 align-top hover:bg-emerald-50/60">
            <td className="whitespace-nowrap px-4 py-2.5">{date}</td>
            <td className="px-4 py-2.5">{row.counterpartyName ?? "—"}{row.unconfirmed
              ? <span title="Manuell erfasst, noch nicht mit einer Bankbuchung abgeglichen" className="ml-2 rounded bg-amber-50 px-1.5 py-0.5 text-xs text-amber-800">manuell · unbestätigt</span>
              : row.manual && <span className="ml-2 rounded bg-slate-100 px-1.5 py-0.5 text-xs text-slate-600">manuell</span>}</td>
            <td className="px-4 py-2.5 text-slate-600"><span className="line-clamp-2">{row.description ?? "—"}</span></td>
            <td className={`whitespace-nowrap px-4 py-2.5 text-right font-medium tabular-nums ${amount < 0 ? "text-red-700" : "text-emerald-700"}`}>{money.format(amount)}</td>
            <td className="whitespace-nowrap px-4 py-2.5 text-right tabular-nums text-slate-500">{money.format(Number(row.balanceAfter))}</td>
            {book}
          </tr>;
        })}</tbody>
      </table>
    </div>
  );
}
