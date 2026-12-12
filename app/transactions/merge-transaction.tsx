"use client";

import { useId, useState, useTransition } from "react";
import { useRouter } from "next/navigation";
import { mergeTransactions } from "./actions";

export type MergeOption = {
  id: string;
  number: number;
  occurredAt: string;
  amount: string;
  label: string;
  /** null = no journal, otherwise whether it is balanced. */
  journal: { balanced: boolean } | null;
  sameAmount: boolean;
};

const day = new Intl.DateTimeFormat("de-DE", { dateStyle: "medium", timeZone: "UTC" });

/**
 * Abgleich on the detail page: merges this booking with a manual or imported
 * one of the same bucket. The manual booking survives; when this one is the
 * imported side, the page moves on to it.
 */
export function MergeTransaction({ transactionId, manual, ownJournal, options, currency }: {
  transactionId: string;
  /** Whether this booking is the manual side. */
  manual: boolean;
  ownJournal: { balanced: boolean } | null;
  options: MergeOption[];
  currency: string;
}) {
  const router = useRouter();
  const prefix = useId();
  const [selected, setSelected] = useState(options.length === 1 && options[0].sameAmount ? options[0].id : "");
  const [keep, setKeep] = useState<"" | "manual" | "bank">("");
  const [error, setError] = useState("");
  const [pending, startTransition] = useTransition();
  const money = new Intl.NumberFormat("de-DE", { style: "currency", currency });
  const option = options.find((item) => item.id === selected);
  const bothJournals = !!option?.journal && !!ownJournal;
  const journalText = (journal: { balanced: boolean } | null) => !journal ? "kein Buchungssatz" : journal.balanced ? "gebucht" : "Buchungssatz offen";

  function merge() {
    if (pending || !option || (bothJournals && !keep)) return;
    setError("");
    startTransition(async () => {
      try {
        const result = await mergeTransactions(transactionId, option.id, bothJournals ? keep : undefined);
        if (result.error) return setError(result.error);
        // The manual booking survives the merge; the imported one is gone.
        if (manual) router.refresh();
        else router.push(`/transactions/${option.id}`);
      } catch {
        setError("Zusammenführen nicht möglich. Bitte lade die Seite neu und versuche es erneut.");
      }
    });
  }

  return (
    <div aria-busy={pending}>
      <p className="text-sm text-slate-600">
        {manual
          ? "Kommt die Bankzeile zu dieser manuellen Buchung per Import, führe sie hier zusammen."
          : "Hast du diese Zahlung schon vorher von Hand erfasst, führe sie hier mit der manuellen Buchung zusammen."}
        {" "}Die manuelle Buchung bleibt mit Buchungssatz, Partner und Beschreibung erhalten; Betrag, Datum und Bankdaten kommen aus dem Import.
        Wird der Import rückgängig gemacht, wird sie wieder zur manuellen Buchung.
      </p>
      {options.length === 0 ? <p className="mt-4 text-sm text-slate-500">
        Keine {manual ? "importierte" : "manuelle"} Buchung in diesem Bucket, die höchstens 5 Tage entfernt liegt und noch nicht abgeglichen ist.
      </p> : <fieldset disabled={pending} className="mt-4 disabled:opacity-60">
        <legend className="text-sm font-medium">{manual ? "Importierte Buchung" : "Manuelle Buchung"} wählen</legend>
        <ul className="mt-2 divide-y divide-slate-100 rounded-lg border border-slate-200">
          {options.map((item) => <li key={item.id}>
            <label className="flex cursor-pointer items-start gap-3 px-4 py-2.5 text-sm hover:bg-slate-50">
              <input type="radio" name={prefix + "-target"} value={item.id} checked={selected === item.id} onChange={() => { setSelected(item.id); setKeep(""); }} className="mt-1 accent-emerald-700" />
              <span className="min-w-0 flex-1">
                <span className="font-medium">Nr. {item.number} · {day.format(new Date(item.occurredAt))}</span>
                <span className="ml-2 text-slate-600">{item.label}</span>
                <span className="ml-2 text-xs text-slate-500">({journalText(item.journal)})</span>
                {!item.sameAmount && <span className="ml-2 rounded bg-amber-50 px-1.5 py-0.5 text-xs text-amber-800">anderer Betrag</span>}
              </span>
              <span className={`whitespace-nowrap tabular-nums ${item.amount.startsWith("-") ? "text-red-700" : "text-emerald-700"}`}>{money.format(Number(item.amount))}</span>
            </label>
          </li>)}
        </ul>

        {option && !option.sameAmount && <p role="status" className="mt-3 text-sm text-amber-800">
          Die Beträge weichen ab. Nach dem Zusammenführen gilt der Betrag der Bank; ein vorhandener Buchungssatz ist dann offen, bis du ihn anpasst.
        </p>}

        {bothJournals && <fieldset className="mt-4">
          <legend className="text-sm font-medium">Beide Buchungen haben einen Buchungssatz. Welcher bleibt erhalten?</legend>
          <div className="mt-2 flex flex-wrap gap-x-6 gap-y-2 text-sm">
            {([["manual", "der manuellen Buchung"], ["bank", "der importierten Buchung"]] as const).map(([value, label]) => <label key={value} className="flex items-center gap-2">
              <input type="radio" name={prefix + "-keep"} value={value} checked={keep === value} onChange={() => setKeep(value)} className="accent-emerald-700" />
              Buchungssatz {label} ({journalText((value === "manual") === manual ? ownJournal : option.journal)})
            </label>)}
          </div>
          <p className="mt-1 text-xs text-slate-500">Der andere Buchungssatz wird gelöscht.</p>
        </fieldset>}

        <button type="button" onClick={merge} disabled={pending || !option || (bothJournals && !keep)} className="mt-4 rounded-lg bg-emerald-700 px-5 py-2.5 text-sm font-semibold text-white hover:bg-emerald-800 disabled:opacity-50">
          {pending ? "Wird zusammengeführt…" : "Zusammenführen"}
        </button>
      </fieldset>}
      {error && <p role="alert" className="mt-3 text-sm text-red-700">{error}</p>}
    </div>
  );
}
