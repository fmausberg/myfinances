"use client";

import { useId, useState, useTransition, type FormEvent } from "react";
import { useRouter } from "next/navigation";
import { bookingAccountTypeLabels } from "@/lib/booking-account-types";
import { toCents, type PostingAccountOption } from "@/lib/journal";
import { deleteJournal, saveJournal } from "../actions";

const inputClass = "w-full rounded-lg border border-slate-300 bg-white px-3 py-2 text-sm outline-none focus:border-emerald-600 focus:ring-2 focus:ring-emerald-100";
const amountClass = `${inputClass} text-right tabular-nums`;
const buttonClass = "rounded-lg bg-emerald-700 px-4 py-2.5 text-sm font-semibold text-white hover:bg-emerald-800 disabled:opacity-50";
const secondaryClass = "rounded-lg border border-slate-300 px-4 py-2.5 text-sm hover:bg-slate-50 disabled:opacity-50";

type Row = { key: number; accountId: string; debit: string; credit: string; description: string };

/** Cents -> "1234,56" for editing (no thousands separators). */
function formatInput(cents: number) {
  const abs = Math.abs(cents);
  return `${Math.floor(abs / 100)},${String(abs % 100).padStart(2, "0")}`;
}

/** Lenient parse of what the user typed; null when it is not a valid unsigned amount. */
function parseInput(raw: string): number | null {
  let value = raw.replace(/\s/g, "");
  if (!value) return 0;
  if (value.includes(",")) value = value.replace(/\./g, "").replace(",", ".");
  if (!/^\d+(\.\d{1,2})?$/.test(value)) return null;
  return toCents(value);
}

let nextKey = 0;
const emptyRow = (cents = 0): Row => ({
  key: nextKey++, accountId: "", description: "",
  debit: cents > 0 ? formatInput(cents) : "", credit: cents < 0 ? formatInput(cents) : "",
});

export function JournalEditor({ journalId, currency, description, descriptionPlaceholder, transactionLine, lines, options, unavailable, backHref }: {
  journalId: string;
  currency: string;
  description: string | null;
  descriptionPlaceholder: string;
  /** Mirrors the transaction; amount is signed with dot separator, e.g. "-12.50". */
  transactionLine: { accountLabel: string; amount: string } | null;
  lines: { accountId: string; amount: string; description: string | null }[];
  options: PostingAccountOption[];
  unavailable: { id: string; label: string }[];
  backHref: string;
}) {
  const router = useRouter();
  const prefix = useId();
  const [pending, startTransition] = useTransition();
  const [error, setError] = useState("");
  const [text, setText] = useState(description ?? "");
  const fixedCents = transactionLine ? toCents(transactionLine.amount) : 0;
  const [rows, setRows] = useState<Row[]>(() => lines.length
    ? lines.map((line) => { const cents = toCents(line.amount); return { ...emptyRow(cents), accountId: line.accountId, description: line.description ?? "" }; })
    // A fresh journal starts with one counter line that balances the transaction.
    : [emptyRow(-fixedCents)]);

  const money = new Intl.NumberFormat("de-DE", { style: "currency", currency });
  const parsed = rows.map((row) => ({ debit: parseInput(row.debit), credit: parseInput(row.credit) }));
  const invalid = parsed.some((row) => row.debit === null || row.credit === null);
  const debitTotal = Math.max(fixedCents, 0) + parsed.reduce((sum, row) => sum + (row.debit ?? 0), 0);
  const creditTotal = Math.max(-fixedCents, 0) + parsed.reduce((sum, row) => sum + (row.credit ?? 0), 0);
  const difference = debitTotal - creditTotal;
  const balanced = !invalid && difference === 0 && rows.some((row) => row.accountId);
  const outgoing = fixedCents < 0;

  const groups = Object.entries(bookingAccountTypeLabels)
    .map(([type, label]) => ({ label, options: options.filter((option) => option.type === type) }))
    .filter((group) => group.options.length);

  function update(key: number, patch: Partial<Row>) {
    setRows((current) => current.map((row) => (row.key === key ? { ...row, ...patch } : row)));
  }
  function balance() {
    // Puts the remaining difference on the last row without an amount, or on a new row.
    const target = rows.findLast((row) => !row.debit && !row.credit);
    const fill = { debit: difference < 0 ? formatInput(difference) : "", credit: difference > 0 ? formatInput(difference) : "" };
    if (target) update(target.key, fill);
    else setRows((current) => [...current, { ...emptyRow(), ...fill }]);
  }

  function run(action: () => Promise<{ error?: string }>, onSuccess: () => void) {
    setError("");
    startTransition(async () => {
      try {
        const result = await action();
        if (result.error) setError(result.error);
        else onSuccess();
      } catch {
        setError("Die Änderung ist fehlgeschlagen. Bitte lade die Seite neu und versuche es erneut.");
      }
    });
  }
  function submit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    if (pending) return;
    const payload = { description: text, lines: rows.map(({ accountId, debit, credit, description }) => ({ accountId, debit, credit, description })) };
    run(() => saveJournal(journalId, payload), () => { router.refresh(); });
  }
  function discard() {
    if (pending || !window.confirm("Buchungssatz verwerfen? Die Transaktion ist danach wieder ungebucht.")) return;
    run(() => deleteJournal(journalId), () => router.push(backHref));
  }

  return (
    <form onSubmit={submit} aria-busy={pending} className="mt-2">
      {transactionLine && <p className="text-sm text-slate-600">
        {outgoing
          ? <>Geld fließt aus dem Bucket ab, er steht daher im <strong>Haben</strong>. Buche den Gegenwert im <strong>Soll</strong> – meist auf ein Aufwandskonto, bei Umbuchungen auf Geldtransit.</>
          : <>Geld fließt dem Bucket zu, er steht daher im <strong>Soll</strong>. Buche den Gegenwert im <strong>Haben</strong> – meist auf ein Ertragskonto, bei Umbuchungen auf Geldtransit.</>}
        {" "}Mehrere Zeilen teilen den Betrag auf (Splitbuchung).
      </p>}
      <fieldset disabled={pending} className="disabled:opacity-60">
        <div className="mt-4 overflow-x-auto">
          <table className="w-full min-w-[720px] text-sm">
            <thead className="text-left text-xs text-slate-500">
              <tr>
                <th scope="col" className="w-[38%] py-2 pr-3 font-medium">Konto</th>
                <th scope="col" className="py-2 pr-3 font-medium">Text</th>
                <th scope="col" className="w-32 py-2 pr-3 text-right font-medium">Soll ({currency})</th>
                <th scope="col" className="w-32 py-2 pr-3 text-right font-medium">Haben ({currency})</th>
                <th scope="col" className="w-10 py-2"><span className="sr-only">Aktionen</span></th>
              </tr>
            </thead>
            <tbody>
              {transactionLine && <tr className="border-t border-slate-200 bg-slate-50 align-middle">
                <td className="px-3 py-2.5 font-medium">{transactionLine.accountLabel} <span className="ml-1 rounded bg-slate-200 px-1.5 py-0.5 text-xs font-normal text-slate-600">aus Transaktion</span></td>
                <td className="px-3 py-2.5 text-slate-500">Bucket-Buchung, folgt automatisch der Transaktion</td>
                <td className="px-3 py-2.5 text-right tabular-nums">{fixedCents > 0 ? money.format(fixedCents / 100) : ""}</td>
                <td className="px-3 py-2.5 text-right tabular-nums">{fixedCents < 0 ? money.format(-fixedCents / 100) : ""}</td>
                <td />
              </tr>}
              {rows.map((row, index) => {
                const label = `Zeile ${index + 1}`;
                const rowParsed = parsed[index];
                return <tr key={row.key} className="border-t border-slate-100 align-top">
                  <td className="py-2 pr-3">
                    <select aria-label={`${label}: Konto`} value={row.accountId} onChange={(event) => update(row.key, { accountId: event.target.value })} className={inputClass}>
                      <option value="">Konto wählen…</option>
                      {unavailable.length > 0 && <optgroup label="Nicht mehr bebuchbar">{unavailable.map((option) => <option key={option.id} value={option.id}>{option.label}</option>)}</optgroup>}
                      {groups.map((group) => <optgroup key={group.label} label={group.label}>
                        {group.options.map((option) => <option key={option.id} value={option.id}>{option.label}</option>)}
                      </optgroup>)}
                    </select>
                  </td>
                  <td className="py-2 pr-3"><input aria-label={`${label}: Text`} value={row.description} maxLength={200} autoComplete="off" onChange={(event) => update(row.key, { description: event.target.value })} className={inputClass} /></td>
                  <td className="py-2 pr-3"><input aria-label={`${label}: Soll`} aria-invalid={rowParsed.debit === null} inputMode="decimal" autoComplete="off" placeholder="0,00" value={row.debit}
                    onChange={(event) => update(row.key, { debit: event.target.value, ...(event.target.value ? { credit: "" } : {}) })} className={`${amountClass} ${rowParsed.debit === null ? "border-red-400" : ""}`} /></td>
                  <td className="py-2 pr-3"><input aria-label={`${label}: Haben`} aria-invalid={rowParsed.credit === null} inputMode="decimal" autoComplete="off" placeholder="0,00" value={row.credit}
                    onChange={(event) => update(row.key, { credit: event.target.value, ...(event.target.value ? { debit: "" } : {}) })} className={`${amountClass} ${rowParsed.credit === null ? "border-red-400" : ""}`} /></td>
                  <td className="py-2 text-right">
                    <button type="button" aria-label={`${label} entfernen`} title="Zeile entfernen" onClick={() => setRows((current) => current.filter((item) => item.key !== row.key))}
                      className="rounded-lg px-2 py-2 text-slate-400 hover:bg-red-50 hover:text-red-700">✕</button>
                  </td>
                </tr>;
              })}
            </tbody>
            <tfoot className="tabular-nums">
              <tr className="border-t-2 border-slate-300 font-semibold">
                <th scope="row" colSpan={2} className="py-2.5 pr-3 text-left">Summe</th>
                <td className="py-2.5 pr-6 text-right">{money.format(debitTotal / 100)}</td>
                <td className="py-2.5 pr-6 text-right">{money.format(creditTotal / 100)}</td>
                <td />
              </tr>
            </tfoot>
          </table>
        </div>

        <div className="mt-3 flex flex-wrap items-center gap-3">
          <button type="button" onClick={() => setRows((current) => [...current, emptyRow()])} className={secondaryClass}>+ Zeile</button>
          {!invalid && difference !== 0 && <button type="button" onClick={balance} className={secondaryClass}>Differenz übernehmen</button>}
          <p role="status" className={`ml-auto rounded-full px-3 py-1 text-xs font-semibold ${invalid ? "bg-red-50 text-red-700" : balanced ? "bg-emerald-50 text-emerald-800" : "bg-amber-50 text-amber-800"}`}>
            {invalid ? "Ungültiger Betrag" : balanced ? "✓ Soll = Haben" : difference !== 0
              ? `Differenz ${money.format(Math.abs(difference) / 100)} im ${difference > 0 ? "Haben" : "Soll"} fehlt`
              : "Konto wählen"}
          </p>
        </div>

        <div className="mt-6 max-w-2xl">
          <label htmlFor={prefix + "-text"} className="text-sm font-medium">Buchungstext</label>
          <input id={prefix + "-text"} value={text} onChange={(event) => setText(event.target.value)} maxLength={1000} autoComplete="off"
            placeholder={descriptionPlaceholder.slice(0, 120)} className={`mt-1 ${inputClass}`} />
        </div>

        <div className="mt-6 flex flex-wrap gap-3">
          <button type="submit" className={buttonClass}>{pending ? "Wird gespeichert…" : balanced ? "Buchen" : "Als offen speichern"}</button>
          <button type="button" onClick={discard} className="rounded-lg border border-red-200 px-4 py-2.5 text-sm text-red-700 hover:bg-red-50">Buchungssatz verwerfen</button>
        </div>
      </fieldset>
      {error && <p role="alert" className="mt-4 text-sm text-red-700">{error}</p>}
    </form>
  );
}
