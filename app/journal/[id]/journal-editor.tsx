"use client";

import { useId, useState, useTransition, type FormEvent } from "react";
import { useRouter } from "next/navigation";
import { bookingAccountTypeLabels } from "@/lib/booking-account-types";
import { accrualAccountTypes, accrualCase, accrualCases, toCents, type AccrualCase, type PostingAccountOption } from "@/lib/journal";
import type { PartnerChoice, PartnerOption } from "@/lib/partner-choice";
import { PartnerCombobox } from "@/components/partner-combobox";
import { deleteJournal, saveJournal } from "../actions";

const inputClass = "w-full rounded-lg border border-slate-300 bg-white px-3 py-2 text-sm outline-none focus:border-emerald-600 focus:ring-2 focus:ring-emerald-100";
const amountClass = `${inputClass} text-right tabular-nums`;
const buttonClass = "rounded-lg bg-emerald-700 px-4 py-2.5 text-sm font-semibold text-white hover:bg-emerald-800 disabled:opacity-50";
const secondaryClass = "rounded-lg border border-slate-300 px-4 py-2.5 text-sm hover:bg-slate-50 disabled:opacity-50";

type Row = { key: number; accountId: string; debit: string; credit: string; description: string; partner: PartnerChoice };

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

const shortDay = new Intl.DateTimeFormat("de-DE", { dateStyle: "medium", timeZone: "UTC" });
const formatDay = (iso: string) => shortDay.format(new Date(iso + "T00:00:00Z"));

/** Last day of the month before the payment, e.g. for fees charged in arrears. */
function previousMonthEnd(paymentDay: string) {
  const [year, month] = paymentDay.split("-").map(Number);
  return new Date(Date.UTC(year, month - 1, 0)).toISOString().slice(0, 10);
}

let nextKey = 0;
const emptyRow = (cents = 0, partner: PartnerChoice = null): Row => ({
  key: nextKey++, accountId: "", description: "", partner,
  debit: cents > 0 ? formatInput(cents) : "", credit: cents < 0 ? formatInput(cents) : "",
});

export function JournalEditor({
  journalId, currency, description, descriptionPlaceholder, transactionLine, paymentDay, accrual, accrualSuggestions, lines, partners, defaultPartnerId, options, unavailable, backHref,
}: {
  journalId: string;
  currency: string;
  description: string | null;
  descriptionPlaceholder: string;
  /** Mirrors the transaction; amount is signed with dot separator, e.g. "-12.50". */
  transactionLine: { accountLabel: string; amount: string } | null;
  /** Date of the transaction ("YYYY-MM-DD"); null for journals without a transaction, which cannot be accrued. */
  paymentDay: string | null;
  /** Saved abweichendes Leistungsdatum with its clearing account. */
  accrual: { date: string; accountId: string } | null;
  accrualSuggestions: Record<AccrualCase, string | null>;
  lines: { accountId: string; amount: string; description: string | null; partnerId: string | null }[];
  partners: PartnerOption[];
  /** Partner of the transaction, preset on new counter lines. */
  defaultPartnerId: string | null;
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
  const defaultPartner: PartnerChoice = defaultPartnerId ? { id: defaultPartnerId } : null;
  const [rows, setRows] = useState<Row[]>(() => lines.length
    ? lines.map((line) => {
      const cents = toCents(line.amount);
      return { ...emptyRow(cents, line.partnerId ? { id: line.partnerId } : null), accountId: line.accountId, description: line.description ?? "" };
    })
    // A fresh journal starts with one counter line that balances the transaction.
    : [emptyRow(-fixedCents, defaultPartner)]);
  // New partners chosen in some row, offered in the other rows as well.
  const pendingPartners = rows.flatMap((row) => (row.partner && !("id" in row.partner) ? [row.partner] : []));
  const partnerNames = new Map(partners.map((partner) => [partner.id, partner.name]));
  const partnerName = (partner: PartnerChoice) => (!partner ? null : "id" in partner ? partnerNames.get(partner.id) ?? null : partner.name);

  const [accrualOn, setAccrualOn] = useState(accrual !== null);
  const [serviceDay, setServiceDay] = useState(accrual?.date ?? (paymentDay ? previousMonthEnd(paymentDay) : ""));

  const money = new Intl.NumberFormat("de-DE", { style: "currency", currency });
  const parsed = rows.map((row) => ({ debit: parseInput(row.debit), credit: parseInput(row.credit) }));
  const invalid = parsed.some((row) => row.debit === null || row.credit === null);
  const debitTotal = Math.max(fixedCents, 0) + parsed.reduce((sum, row) => sum + (row.debit ?? 0), 0);
  const creditTotal = Math.max(-fixedCents, 0) + parsed.reduce((sum, row) => sum + (row.credit ?? 0), 0);
  const difference = debitTotal - creditTotal;
  const balanced = !invalid && difference === 0 && rows.some((row) => row.accountId);
  const outgoing = fixedCents < 0;

  // Accrual: the counter lines go to the service date, a clearing account bridges to the payment.
  const counterCents = parsed.reduce((sum, row) => sum + (row.debit ?? 0) - (row.credit ?? 0), 0);
  const expenseSide = counterCents !== 0 ? counterCents > 0 : outgoing;
  const validServiceDay = /^\d{4}-\d{2}-\d{2}$/.test(serviceDay);
  const currentCase = paymentDay && validServiceDay ? accrualCase(expenseSide, serviceDay, paymentDay) : null;
  const suggested = currentCase ? accrualSuggestions[currentCase] : null;
  // null = follow the suggestion; a saved account that matches it keeps following it.
  const [clearingChoice, setClearingChoice] = useState<string | null>(() => {
    if (!accrual || !paymentDay) return null;
    return accrual.accountId === accrualSuggestions[accrualCase(expenseSide, accrual.date, paymentDay)] ? null : accrual.accountId;
  });
  const clearingId = clearingChoice ?? suggested ?? "";
  const clearingOptions = options.filter((option) => accrualAccountTypes.includes(option.type));
  const clearingGroups = Object.entries(bookingAccountTypeLabels)
    .map(([type, label]) => ({ label, options: clearingOptions.filter((option) => option.type === type) }))
    .filter((group) => group.options.length);
  const labels = new Map([...options, ...unavailable].map((option) => [option.id, option.label]));
  // Mirrors saveOwnedJournal: one clearing line per partner of the counter lines.
  const clearingSums = new Map<string, { partner: string | null; cents: number }>();
  rows.forEach((row, index) => {
    const name = partnerName(row.partner);
    const key = name?.toLocaleLowerCase("de-DE") ?? "";
    const entry = clearingSums.get(key) ?? { partner: name, cents: 0 };
    entry.cents += (parsed[index].debit ?? 0) - (parsed[index].credit ?? 0);
    clearingSums.set(key, entry);
  });
  const clearingByPartner = [...clearingSums.values()].filter((entry) => entry.cents !== 0).map((entry) => ({ label: labels.get(clearingId) ?? "", ...entry }));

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
    else setRows((current) => [...current, { ...emptyRow(0, defaultPartner), ...fill }]);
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
    const payload = {
      description: text,
      lines: rows.map(({ accountId, debit, credit, description, partner }) => ({ accountId, debit, credit, description, partner })),
      accrual: paymentDay && accrualOn ? { date: serviceDay, accountId: clearingId } : null,
    };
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
          <table className="w-full min-w-[960px] text-sm">
            <thead className="text-left text-xs text-slate-500">
              <tr>
                <th scope="col" className="w-[30%] py-2 pr-3 font-medium">Konto</th>
                <th scope="col" className="w-[22%] py-2 pr-3 font-medium">Partner</th>
                <th scope="col" className="py-2 pr-3 font-medium">Text</th>
                <th scope="col" className="w-32 py-2 pr-3 text-right font-medium">Soll ({currency})</th>
                <th scope="col" className="w-32 py-2 pr-3 text-right font-medium">Haben ({currency})</th>
                <th scope="col" className="w-10 py-2"><span className="sr-only">Aktionen</span></th>
              </tr>
            </thead>
            <tbody>
              {transactionLine && <tr className="border-t border-slate-200 bg-slate-50 align-middle">
                <td className="px-3 py-2.5 font-medium">{transactionLine.accountLabel} <span className="ml-1 rounded bg-slate-200 px-1.5 py-0.5 text-xs font-normal text-slate-600">aus Transaktion</span></td>
                <td className="px-3 py-2.5 text-slate-500">{partnerName(defaultPartner)}</td>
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
                  <td className="py-2 pr-3">
                    <PartnerCombobox label={`${label}: Partner`} partners={partners} pending={pendingPartners} value={row.partner} onChange={(partner) => update(row.key, { partner })} />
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
                <th scope="row" colSpan={3} className="py-2.5 pr-3 text-left">Summe</th>
                <td className="py-2.5 pr-6 text-right">{money.format(debitTotal / 100)}</td>
                <td className="py-2.5 pr-6 text-right">{money.format(creditTotal / 100)}</td>
                <td />
              </tr>
            </tfoot>
          </table>
        </div>

        <div className="mt-3 flex flex-wrap items-center gap-3">
          <button type="button" onClick={() => setRows((current) => [...current, emptyRow(0, defaultPartner)])} className={secondaryClass}>+ Zeile</button>
          {!invalid && difference !== 0 && <button type="button" onClick={balance} className={secondaryClass}>Differenz übernehmen</button>}
          <p role="status" className={`ml-auto rounded-full px-3 py-1 text-xs font-semibold ${invalid ? "bg-red-50 text-red-700" : balanced ? "bg-emerald-50 text-emerald-800" : "bg-amber-50 text-amber-800"}`}>
            {invalid ? "Ungültiger Betrag" : balanced ? "✓ Soll = Haben" : difference !== 0
              ? `Differenz ${money.format(Math.abs(difference) / 100)} im ${difference > 0 ? "Haben" : "Soll"} fehlt`
              : "Konto wählen"}
          </p>
        </div>

        {paymentDay && <div className="mt-6 rounded-lg border border-slate-200 p-4">
          <label className="flex items-center gap-2 text-sm font-medium">
            <input type="checkbox" checked={accrualOn} onChange={(event) => setAccrualOn(event.target.checked)} className="size-4 accent-emerald-700" />
            Abweichendes Leistungsdatum
          </label>
          {accrualOn && <>
            <p className="mt-2 text-sm text-slate-600">
              Die Gegenbuchungen werden dem Leistungsdatum zugeordnet, das Geld fließt weiter am {formatDay(paymentDay)}.
              Dazwischen steht der Betrag als {currentCase ? accrualCases[currentCase].label : "Abgrenzung"} in der Bilanz.
            </p>
            <div className="mt-3 grid gap-3 sm:grid-cols-[12rem_1fr]">
              <div>
                <label htmlFor={prefix + "-service"} className="text-xs font-medium text-slate-600">Leistungsdatum</label>
                <input id={prefix + "-service"} type="date" required value={serviceDay} onChange={(event) => setServiceDay(event.target.value)} className={`mt-1 ${inputClass}`} />
              </div>
              <div>
                <label htmlFor={prefix + "-clearing"} className="text-xs font-medium text-slate-600">Abgrenzungskonto</label>
                <select id={prefix + "-clearing"} value={clearingId} onChange={(event) => setClearingChoice(event.target.value || null)} className={`mt-1 ${inputClass}`}>
                  <option value="">{suggested ? "Vorschlag verwenden" : "Konto wählen…"}</option>
                  {unavailable.some((option) => option.id === clearingId) && <option value={clearingId}>{labels.get(clearingId)}</option>}
                  {clearingGroups.map((group) => <optgroup key={group.label} label={group.label}>
                    {group.options.map((option) => <option key={option.id} value={option.id}>{option.label}{option.id === suggested ? " (Vorschlag)" : ""}</option>)}
                  </optgroup>)}
                </select>
              </div>
            </div>
            {validServiceDay && serviceDay === paymentDay && <p className="mt-3 text-sm text-amber-800">Das Leistungsdatum entspricht dem Zahlungsdatum, eine Abgrenzung ist nicht nötig.</p>}
            {validServiceDay && serviceDay !== paymentDay && counterCents !== 0 && clearingId && transactionLine && <AccrualPreview
              entries={[
                {
                  day: serviceDay, title: "Leistung",
                  lines: [
                    ...rows.map((row, index) => ({ label: labels.get(row.accountId) ?? "Konto wählen…", partner: partnerName(row.partner), cents: (parsed[index].debit ?? 0) - (parsed[index].credit ?? 0) })).filter((line) => line.cents !== 0),
                    ...clearingByPartner.map((line) => ({ ...line, cents: -line.cents })),
                  ],
                },
                { day: paymentDay, title: "Zahlung", lines: [...clearingByPartner, { label: transactionLine.accountLabel, partner: null, cents: fixedCents }] },
              ].sort((a, b) => a.day.localeCompare(b.day))}
              money={money}
            />}
          </>}
        </div>}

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

function AccrualPreview({ entries, money }: {
  entries: { day: string; title: string; lines: { label: string; partner: string | null; cents: number }[] }[];
  money: Intl.NumberFormat;
}) {
  return (
    <div className="mt-4">
      <p className="text-xs font-medium text-slate-600">Wird als zwei Buchungssätze gebucht:</p>
      <div className="mt-2 grid gap-3 md:grid-cols-2">
        {entries.map((entry) => <div key={entry.title} className="rounded-lg bg-slate-50 p-3">
          <p className="text-xs text-slate-500">{formatDay(entry.day)} · {entry.title}</p>
          <table className="mt-1 w-full text-sm tabular-nums">
            <tbody>
              {[...entry.lines].sort((a, b) => b.cents - a.cents).map((line, index) => <tr key={index}>
                <td className="w-14 py-0.5 text-xs text-slate-500">{line.cents > 0 ? "Soll" : "Haben"}</td>
                <td className="py-0.5 pr-3">{line.label}{line.partner && <span className="text-slate-500"> · {line.partner}</span>}</td>
                <td className="py-0.5 text-right">{money.format(Math.abs(line.cents) / 100)}</td>
              </tr>)}
            </tbody>
          </table>
        </div>)}
      </div>
    </div>
  );
}
