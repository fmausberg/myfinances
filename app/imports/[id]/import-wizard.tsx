"use client";

import { useId, useMemo, useState, useTransition } from "react";
import {
  DATE_FORMATS, EXTRA_LABELS, FIELD_LABELS, TIME_FIELD, columnLabel, detectHeaderRow, hasTimeOfDay, mapRows, parseCsv, suggestMapping, validateMapping,
  type CsvMapping, type Delimiter, type ExtraField, type MappedField,
} from "@/lib/csv-import";
import type { ImportMatch } from "@/lib/transaction-import-service";
import { previewImportMatches, runImport } from "../actions";

const inputClass = "mt-1 w-full rounded-lg border border-slate-300 bg-white px-3 py-2 text-sm outline-none focus:border-emerald-600 focus:ring-2 focus:ring-emerald-100";
const DELIMITER_LABELS: Record<Delimiter, string> = { ";": "Semikolon ( ; )", ",": "Komma ( , )", "\t": "Tabulator", "|": "Senkrechter Strich ( | )" };
const FIELDS: { field: MappedField; hint?: string; required?: boolean }[] = [
  { field: "amount", required: true, hint: "Pflichtfeld" },
  { field: "occurredAt", hint: "Pflicht: Buchungs- oder Valutadatum" },
  { field: "valueDate", hint: "Pflicht: Buchungs- oder Valutadatum" },
  { field: "counterpartyName", hint: "Optional" },
  { field: "description", hint: "Optional" },
  { field: "externalId", hint: "Optional – empfohlen für die Duplikaterkennung" },
  { field: "reference", hint: "Optional" },
];
/** The optional second column offered below a field, with the checkbox that reveals it. */
const EXTRAS: Partial<Record<MappedField, { extra: ExtraField; toggle: string; hint: string }>> = {
  counterpartyName: {
    extra: "counterpartyOutgoing",
    toggle: "Auftraggeber und Empfänger stehen in zwei Spalten",
    hint: "Bei Geldeingang (positiver Betrag) wird die obere Spalte genommen, bei Geldausgang diese. Ist die Zelle leer, gilt die andere.",
  },
  occurredAt: { extra: TIME_FIELD.occurredAt, toggle: "Uhrzeit aus einer weiteren Spalte", hint: "z. B. 14:35 oder 14:35:12" },
  valueDate: { extra: TIME_FIELD.valueDate, toggle: "Uhrzeit aus einer weiteren Spalte", hint: "z. B. 14:35 oder 14:35:12" },
};
const day = new Intl.DateTimeFormat("de-DE", { dateStyle: "medium", timeZone: "UTC" });
const dayTime = new Intl.DateTimeFormat("de-DE", { dateStyle: "medium", timeStyle: "short", timeZone: "UTC" });
const formatDate = (date: Date) => (hasTimeOfDay(date) ? dayTime : day).format(date);

export function ImportWizard({ importId, preview, lineCount, currency, initialMapping }: {
  importId: string;
  preview: string;
  lineCount: number;
  currency: string;
  initialMapping: CsvMapping;
}) {
  const prefix = useId();
  const [mapping, setMapping] = useState(initialMapping);
  // Second-column selects the user opened but has not filled in yet.
  const [opened, setOpened] = useState<ExtraField[]>([]);
  const [pending, startTransition] = useTransition();
  const [error, setError] = useState("");
  // Abgleich step: the matches found for exactly this mapping; any change to the mapping discards them.
  const [review, setReview] = useState<{ mapping: CsvMapping; matches: ImportMatch[] } | null>(null);
  const [choice, setChoice] = useState<Record<number, string>>({});
  const matches = review?.mapping === mapping ? review.matches : null;
  const rows = useMemo(() => parseCsv(preview, mapping.delimiter), [preview, mapping.delimiter]);
  const headers = rows[mapping.headerRow] ?? [];
  const firstData = rows.slice(mapping.headerRow + 1).find((row) => row.some((cell) => cell.trim())) ?? [];
  const results = useMemo(() => mapRows(rows, mapping, 10), [rows, mapping]);
  const validation = validateMapping(mapping, headers.length);
  const problem = typeof validation === "string" ? validation : "";
  const money = new Intl.NumberFormat("de-DE", { style: "currency", currency });

  function update(patch: Partial<CsvMapping>) {
    setMapping((current) => ({ ...current, ...patch }));
  }
  function setColumn(field: MappedField, value: string) {
    setMapping((current) => ({ ...current, columns: { ...current.columns, [field]: value === "" ? null : Number(value) } }));
  }
  function setExtraColumn(field: ExtraField, value: string) {
    setMapping((current) => ({ ...current, extraColumns: { ...current.extraColumns, [field]: value === "" ? null : Number(value) } }));
  }
  function toggleExtra(field: ExtraField, on: boolean) {
    setOpened((current) => on ? [...current, field] : current.filter((item) => item !== field));
    if (!on) setExtraColumn(field, "");
  }
  function columnOptions() {
    return headers.map((_, index) => <option key={index} value={index}>{columnLabel(headers, index)}{firstData[index]?.trim() ? ` (z. B. ${firstData[index].trim().slice(0, 30)})` : ""}</option>);
  }
  function changeDelimiter(delimiter: Delimiter) {
    const parsed = parseCsv(preview, delimiter);
    setMapping(suggestMapping(parsed, detectHeaderRow(parsed), delimiter));
  }
  function execute(merges: { line: number; transactionId: string }[]) {
    return runImport(importId, mapping, merges).then((result) => { if (result.error) setError(result.error); });
  }
  /** First looks for manual bookings the rows fit; only when there are none it imports right away. */
  function submit() {
    if (pending || problem) return;
    setError("");
    startTransition(async () => {
      try {
        const result = await previewImportMatches(importId, mapping);
        if (!result.matches) return setError(result.error);
        if (result.matches.length === 0) return await execute([]);
        setReview({ mapping, matches: result.matches });
        setChoice(Object.fromEntries(result.matches.flatMap((match) => match.suggested ? [[match.line, match.suggested]] : [])));
      } catch {
        setError("Import nicht möglich. Bitte lade die Seite neu und versuche es erneut.");
      }
    });
  }
  function confirm() {
    if (pending || !matches) return;
    setError("");
    startTransition(async () => {
      try {
        await execute(Object.entries(choice).filter(([, id]) => id).map(([line, transactionId]) => ({ line: Number(line), transactionId })));
      } catch {
        setError("Import nicht möglich. Bitte lade die Seite neu und versuche es erneut.");
      }
    });
  }
  const chosenIds = new Set(Object.values(choice).filter(Boolean));
  const mergeCount = matches ? matches.filter((match) => choice[match.line]).length : 0;

  return (
    <div aria-busy={pending}>
      <section className="mt-8 rounded-xl border border-emerald-200 bg-white p-6 shadow-sm" aria-labelledby={prefix + "-format"}>
        <h2 id={prefix + "-format"} className="text-lg font-semibold">2. Dateiformat</h2>
        <fieldset disabled={pending} className="mt-4 grid gap-4 sm:grid-cols-2 lg:grid-cols-4">
          <div><label htmlFor={prefix + "-delimiter"} className="text-sm font-medium">Trennzeichen</label>
            <select id={prefix + "-delimiter"} value={mapping.delimiter} onChange={(event) => changeDelimiter(event.target.value as Delimiter)} className={inputClass}>
              {Object.entries(DELIMITER_LABELS).map(([value, label]) => <option key={value} value={value}>{label}</option>)}
            </select></div>
          <div><label htmlFor={prefix + "-header"} className="text-sm font-medium">Kopfzeile</label>
            <select id={prefix + "-header"} value={mapping.headerRow} onChange={(event) => setMapping(suggestMapping(rows, Number(event.target.value), mapping.delimiter))} className={inputClass}>
              {rows.slice(0, 30).map((row, index) => <option key={index} value={index}>Zeile {index + 1}: {row.join(" | ").slice(0, 60)}</option>)}
            </select></div>
          <div><label htmlFor={prefix + "-date"} className="text-sm font-medium">Datumsformat</label>
            <select id={prefix + "-date"} value={mapping.dateFormat} onChange={(event) => update({ dateFormat: event.target.value as CsvMapping["dateFormat"] })} className={inputClass}>
              {DATE_FORMATS.map((format) => <option key={format} value={format}>{format}</option>)}
            </select></div>
          <div><label htmlFor={prefix + "-decimal"} className="text-sm font-medium">Dezimaltrennzeichen</label>
            <select id={prefix + "-decimal"} value={mapping.decimalSeparator} onChange={(event) => update({ decimalSeparator: event.target.value as CsvMapping["decimalSeparator"] })} className={inputClass}>
              <option value=",">Komma (1.234,56)</option><option value=".">Punkt (1,234.56)</option>
            </select></div>
          <label className="flex items-center gap-2 text-sm sm:col-span-2 lg:col-span-4"><input type="checkbox" checked={mapping.invertAmount} onChange={(event) => update({ invertAmount: event.target.checked })} className="accent-emerald-700" />Vorzeichen umkehren (z. B. bei Kreditkarten-Exporten, in denen Ausgaben positiv sind)</label>
        </fieldset>
      </section>

      <section className="mt-6 rounded-xl border border-emerald-200 bg-white p-6 shadow-sm" aria-labelledby={prefix + "-mapping"}>
        <h2 id={prefix + "-mapping"} className="text-lg font-semibold">3. Spalten zuordnen</h2>
        <p className="mt-1 text-sm text-slate-600">Betrag und mindestens ein Datum sind Pflicht. Ist nur das Valutadatum zugeordnet, wird es auch als Buchungsdatum verwendet. Eine Spalte der Datei kann mehreren Feldern zugeordnet werden.</p>
        <fieldset disabled={pending} className="mt-4 disabled:opacity-60">
          <table className="w-full text-sm">
            <thead className="text-left text-xs text-slate-500">
              <tr><th scope="col" className="w-2/5 py-2 pr-4 font-medium">Feld der Buchung</th><th scope="col" className="py-2 font-medium">Spalte aus der Datei</th></tr>
            </thead>
            <tbody>
              {FIELDS.map(({ field, hint, required }) => {
                const extra = EXTRAS[field];
                const split = field === "counterpartyName" && mapping.extraColumns.counterpartyOutgoing !== null;
                const extraOn = !!extra && (mapping.extraColumns[extra.extra] !== null || opened.includes(extra.extra));
                return <tr key={field} className="border-t border-slate-100">
                  <th scope="row" className="py-3 pr-4 text-left align-top font-normal">
                    <label htmlFor={`${prefix}-${field}`} className="font-medium">{split ? "Partnername bei Geldeingang (Auftraggeber)" : FIELD_LABELS[field]}{required && " *"}</label>
                    <p id={`${prefix}-${field}-hint`} className="mt-0.5 text-xs text-slate-500">{hint}</p>
                  </th>
                  <td className="py-3 align-top">
                    <select id={`${prefix}-${field}`} value={mapping.columns[field] ?? ""} onChange={(event) => setColumn(field, event.target.value)} className={inputClass.replace("mt-1 ", "")} aria-describedby={`${prefix}-${field}-hint`}>
                      <option value="">— nicht zugeordnet —</option>
                      {columnOptions()}
                    </select>
                    {extra && mapping.columns[field] !== null && <div className="mt-2">
                      <label className="flex items-center gap-2 text-xs text-slate-600">
                        <input type="checkbox" checked={extraOn} onChange={(event) => toggleExtra(extra.extra, event.target.checked)} className="accent-emerald-700" aria-controls={`${prefix}-${extra.extra}`} />
                        {extra.toggle}
                      </label>
                      {extraOn && <div className="mt-2 border-l-2 border-emerald-200 pl-3">
                        <label htmlFor={`${prefix}-${extra.extra}`} className="text-xs font-medium">{EXTRA_LABELS[extra.extra]}</label>
                        <select id={`${prefix}-${extra.extra}`} value={mapping.extraColumns[extra.extra] ?? ""} onChange={(event) => setExtraColumn(extra.extra, event.target.value)} className={inputClass} aria-describedby={`${prefix}-${extra.extra}-hint`}>
                          <option value="">— Spalte wählen —</option>
                          {columnOptions()}
                        </select>
                        <p id={`${prefix}-${extra.extra}-hint`} className="mt-1 text-xs text-slate-500">{extra.hint}</p>
                      </div>}
                    </div>}
                  </td>
                </tr>;
              })}
            </tbody>
          </table>
          <label className="mt-4 flex items-start gap-2 border-t border-slate-100 pt-4 text-sm">
            <input type="checkbox" checked={mapping.includeTime} onChange={(event) => update({ includeTime: event.target.checked })} className="mt-0.5 accent-emerald-700" />
            <span>Uhrzeit übernehmen, wenn sie im Datumsfeld steht (z. B. „03.12.2026 14:35“)<span className="block text-xs text-slate-500">Ohne Häkchen wird nur der Tag gespeichert. Eine Uhrzeit aus einer weiteren Spalte wird immer übernommen.</span></span>
          </label>
        </fieldset>
      </section>

      <section className="mt-6" aria-labelledby={prefix + "-preview"}>
        <h2 id={prefix + "-preview"} className="text-lg font-semibold">4. Vorschau der ersten {results.length} Buchungen</h2>
        <p className="mt-1 text-sm text-slate-600">Die Datei hat {lineCount} Zeilen. Fehlerhafte Zeilen werden beim Import übersprungen und anschließend aufgelistet.</p>
        <div role="region" aria-label="Vorschau" tabIndex={0} className="mt-4 overflow-x-auto rounded-xl border border-slate-200 bg-white shadow-sm">
          <table className="w-full text-sm">
            <thead className="bg-slate-50 text-left text-xs text-slate-500"><tr>{["Zeile", "Buchungsdatum", "Valuta", "Betrag", "Partner", "Verwendungszweck", "Bank-ID"].map((label) => <th scope="col" key={label} className="px-3 py-3 font-medium">{label}</th>)}</tr></thead>
            <tbody>{results.map((result) => result.ok
              ? <tr key={result.line} className="border-t border-slate-100 align-top">
                <td className="px-3 py-2 tabular-nums text-slate-500">{result.line}</td>
                <td className="whitespace-nowrap px-3 py-2">{formatDate(result.row.occurredAt)}</td>
                <td className="whitespace-nowrap px-3 py-2">{result.row.valueDate ? formatDate(result.row.valueDate) : "—"}</td>
                <td className={`whitespace-nowrap px-3 py-2 text-right tabular-nums ${result.row.amount.startsWith("-") ? "text-red-700" : "text-emerald-700"}`}>{money.format(Number(result.row.amount))}</td>
                <td className="px-3 py-2">{result.row.counterpartyName ?? "—"}</td>
                <td className="max-w-xs px-3 py-2 text-slate-600"><span className="line-clamp-2">{result.row.description ?? "—"}</span></td>
                <td className="max-w-32 truncate px-3 py-2 font-mono text-xs text-slate-500">{result.row.externalId ?? "—"}</td>
              </tr>
              : <tr key={result.line} className="border-t border-red-100 bg-red-50 align-top">
                <td className="px-3 py-2 tabular-nums text-slate-500">{result.line}</td>
                <td colSpan={6} className="px-3 py-2 text-red-800">{result.error}</td>
              </tr>)}
            </tbody>
          </table>
        </div>
      </section>

      {!matches && <div className="mt-6 flex flex-wrap items-center gap-4">
        <button type="button" onClick={submit} disabled={pending || !!problem} className="rounded-lg bg-emerald-700 px-5 py-2.5 text-sm font-semibold text-white hover:bg-emerald-800 disabled:opacity-50">{pending ? "Wird geprüft…" : "Weiter"}</button>
        {problem && <p role="status" className="text-sm text-amber-800">{problem}</p>}
      </div>}

      {matches && <section className="mt-8 rounded-xl border border-emerald-200 bg-white p-6 shadow-sm" aria-labelledby={prefix + "-match"}>
        <h2 id={prefix + "-match"} className="text-lg font-semibold">5. Abgleich mit manuellen Buchungen</h2>
        <p className="mt-1 text-sm text-slate-600">
          {matches.length === 1 ? "Eine Zeile der Datei passt" : `${matches.length} Zeilen der Datei passen`} zu manuell erfassten Buchungen (gleicher Betrag, höchstens 5 Tage auseinander).
          Eine abgeglichene Buchung behält ihren Buchungssatz, Partner und deine Beschreibung; Betrag, Datum und Bankdaten kommen aus der Datei.
          Eindeutige Treffer sind vorausgewählt.
        </p>
        <fieldset disabled={pending} className="mt-4 disabled:opacity-60">
          <div role="region" aria-label="Abgleich" tabIndex={0} className="overflow-x-auto rounded-lg border border-slate-200">
            <table className="w-full text-sm">
              <thead className="bg-slate-50 text-left text-xs text-slate-500"><tr>{["Zeile", "Datum", "Betrag", "Aus der Datei", "Abgleichen mit"].map((label) => <th scope="col" key={label} className="px-3 py-3 font-medium">{label}</th>)}</tr></thead>
              <tbody>{matches.map((match) => <tr key={match.line} className="border-t border-slate-100 align-top">
                <td className="px-3 py-2 tabular-nums text-slate-500">{match.line}</td>
                <td className="whitespace-nowrap px-3 py-2">{formatDate(new Date(match.occurredAt))}</td>
                <td className={`whitespace-nowrap px-3 py-2 text-right tabular-nums ${match.amount.startsWith("-") ? "text-red-700" : "text-emerald-700"}`}>{money.format(Number(match.amount))}</td>
                <td className="max-w-xs px-3 py-2"><span className="line-clamp-2">{[match.counterpartyName, match.description].filter(Boolean).join(" · ") || "—"}</span></td>
                <td className="px-3 py-2">
                  <label className="sr-only" htmlFor={`${prefix}-match-${match.line}`}>Zeile {match.line} abgleichen mit</label>
                  <select id={`${prefix}-match-${match.line}`} value={choice[match.line] ?? ""} onChange={(event) => setChoice((current) => ({ ...current, [match.line]: event.target.value }))} className={inputClass.replace("mt-1 ", "") + " min-w-72"}>
                    <option value="">Nicht abgleichen – neu anlegen</option>
                    {match.candidates.map((candidate) => <option key={candidate.id} value={candidate.id} disabled={chosenIds.has(candidate.id) && choice[match.line] !== candidate.id}>
                      Nr. {candidate.number} · {day.format(new Date(candidate.occurredAt))} · {[candidate.counterpartyName, candidate.description].filter(Boolean).join(" · ").slice(0, 60) || "ohne Beschreibung"}{candidate.hasJournal ? " · gebucht" : ""}
                    </option>)}
                  </select>
                  {match.candidates.length > 1 && <p className="mt-1 text-xs text-amber-800">{match.candidates.length} mögliche Buchungen – bitte wählen.</p>}
                </td>
              </tr>)}</tbody>
            </table>
          </div>
        </fieldset>
        <div className="mt-6 flex flex-wrap items-center gap-4">
          <button type="button" onClick={confirm} disabled={pending} className="rounded-lg bg-emerald-700 px-5 py-2.5 text-sm font-semibold text-white hover:bg-emerald-800 disabled:opacity-50">{pending ? "Wird importiert…" : mergeCount ? `Importieren und ${mergeCount} abgleichen` : "Importieren ohne Abgleich"}</button>
          <button type="button" onClick={() => setReview(null)} disabled={pending} className="rounded-lg border border-slate-300 px-4 py-2.5 text-sm hover:bg-slate-50 disabled:opacity-50">Zurück zur Zuordnung</button>
        </div>
      </section>}
      {error && <p role="alert" className="mt-4 text-sm text-red-700">{error}</p>}
    </div>
  );
}
