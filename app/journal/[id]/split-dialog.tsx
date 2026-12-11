"use client";

import { useEffect, useId, useRef, useState } from "react";
import type { PartnerChoice, PartnerOption } from "@/lib/partner-choice";
import type { PostingAccountOption } from "@/lib/journal";
import { bookingAccountTypeLabels } from "@/lib/booking-account-types";
import { PartnerCombobox } from "@/components/partner-combobox";
import {
  MAX_SPLIT_PARTICIPANTS, computeSplit, newSplitSeed, parseShareAmount, parseWeight, splitModes, splitShareAccountTypes, type SplitMode,
} from "@/lib/split";

const inputClass = "w-full rounded-lg border border-slate-300 bg-white px-3 py-2 text-sm outline-none focus:border-emerald-600 focus:ring-2 focus:ring-emerald-100";
const buttonClass = "rounded-lg bg-emerald-700 px-4 py-2.5 text-sm font-semibold text-white hover:bg-emerald-800 disabled:opacity-50";
const secondaryClass = "rounded-lg border border-slate-300 px-4 py-2.5 text-sm hover:bg-slate-50 disabled:opacity-50";

export type SplitParticipantRow = { key: number; owner: boolean; partner: PartnerChoice; value: string };
/** Aufteilung of an editor row; shareAccountId "" follows the suggestion. */
export type RowSplit = { mode: SplitMode; shareAccountId: string; seed: number; participants: SplitParticipantRow[] };

let nextKey = 0;
export const participantRow = (fields: Partial<Omit<SplitParticipantRow, "key">>): SplitParticipantRow => ({
  key: nextKey++, owner: false, partner: null, value: "", ...fields,
});

const partnerKey = (partner: PartnerChoice) => (!partner ? "" : "id" in partner ? `id:${partner.id}` : `new:${partner.type}:${partner.name.trim().toLocaleLowerCase("de-DE")}`);

/** Cents per participant of a row split, or why they cannot be computed yet. */
export function evaluateSplit(split: RowSplit, totalCents: number): { cents: number[] } | { error: string } {
  if (split.participants.some((item) => !item.owner && !item.partner)) return { error: "Bitte wähle für jede Person einen Partner." };
  const keys = split.participants.filter((item) => !item.owner).map((item) => partnerKey(item.partner));
  if (new Set(keys).size !== keys.length) return { error: "Jeder Partner darf nur einmal teilnehmen." };
  if (!keys.length) return { error: "Bitte wähle mindestens einen Partner." };
  const participants = split.participants.map((item) => {
    if (split.mode === "EQUAL" || (split.mode === "AMOUNT" && item.owner)) return { owner: item.owner, value: null };
    return { owner: item.owner, value: split.mode === "AMOUNT" ? parseShareAmount(item.value) : parseWeight(item.value) };
  });
  if (split.mode !== "EQUAL" && participants.some((item, index) => item.value === null && !(split.mode === "AMOUNT" && split.participants[index].owner))) {
    return { error: split.mode === "AMOUNT" ? "Bitte gib für jeden Partner einen gültigen Betrag an." : `Bitte gib für jede Person ${split.mode === "PERCENT" ? "einen Prozentsatz" : "einen Anteil"} an.` };
  }
  return computeSplit(totalCents, split.mode, participants, split.seed);
}

/**
 * Aufteilen: who shares the line and how. The owner's share stays on the line's
 * account; every partner's share becomes a receivable (or, for an income, a
 * liability) with the partner and the line's account as purpose.
 */
export function SplitDialog({
  title, totalCents, money, initial, defaultPartnerIds, partners, pendingPartners, options, unavailable, suggestedShareAccountId, onApply, onRemove, onClose,
}: {
  title: string;
  totalCents: number;
  money: Intl.NumberFormat;
  initial: RowSplit | null;
  /** Teilnehmer of the row's project, preselected for a new split. */
  defaultPartnerIds: string[];
  partners: PartnerOption[];
  pendingPartners: { name: string; type: "NATURAL_PERSON" | "LEGAL_ENTITY" }[];
  options: PostingAccountOption[];
  unavailable: { id: string; label: string }[];
  suggestedShareAccountId: string | null;
  onApply: (split: RowSplit) => void;
  onRemove: () => void;
  onClose: () => void;
}) {
  const prefix = useId();
  const dialog = useRef<HTMLDialogElement>(null);
  const [split, setSplit] = useState<RowSplit>(() => initial ?? {
    mode: "EQUAL", shareAccountId: "", seed: newSplitSeed(),
    participants: [
      participantRow({ owner: true }),
      ...(defaultPartnerIds.length ? defaultPartnerIds.map((id) => participantRow({ partner: { id } })) : [participantRow({})]),
    ],
  });
  const [error, setError] = useState("");
  useEffect(() => {
    if (dialog.current && !dialog.current.open) dialog.current.showModal();
  }, []);

  const owner = split.participants.find((item) => item.owner);
  const result = evaluateSplit(split, totalCents);
  const shareId = split.shareAccountId || suggestedShareAccountId || "";
  const shareOptions = options.filter((option) => splitShareAccountTypes.includes(option.type));
  const shareGroups = Object.entries(bookingAccountTypeLabels)
    .map(([type, label]) => ({ label, options: shareOptions.filter((option) => option.type === type) }))
    .filter((group) => group.options.length);
  const missingDefaults = defaultPartnerIds.filter((id) => !split.participants.some((item) => item.partner && "id" in item.partner && item.partner.id === id));
  const otherPending = [
    ...pendingPartners,
    ...split.participants.flatMap((item) => (item.partner && !("id" in item.partner) ? [item.partner] : [])),
  ];

  function update(key: number, patch: Partial<SplitParticipantRow>) {
    setSplit((current) => ({ ...current, participants: current.participants.map((item) => (item.key === key ? { ...item, ...patch } : item)) }));
  }
  function setOwner(included: boolean) {
    setSplit((current) => ({
      ...current,
      participants: included ? [participantRow({ owner: true }), ...current.participants] : current.participants.filter((item) => !item.owner),
    }));
  }
  function setMode(mode: SplitMode) {
    // Anteile start with one share each; other modes keep what was typed.
    setSplit((current) => ({
      ...current, mode,
      participants: current.participants.map((item) => (mode === "SHARES" && !item.value.trim() ? { ...item, value: "1" } : item)),
    }));
  }
  function add(partnerIds: (string | null)[]) {
    setSplit((current) => ({
      ...current,
      participants: [...current.participants, ...partnerIds.map((id) => participantRow({ partner: id ? { id } : null, value: current.mode === "SHARES" ? "1" : "" }))]
        .slice(0, MAX_SPLIT_PARTICIPANTS),
    }));
  }
  function apply() {
    if ("error" in result) {
      setError(result.error);
      return;
    }
    if (!shareId) {
      setError("Bitte wähle das Konto für die Anteile der Partner.");
      return;
    }
    onApply({ ...split, shareAccountId: split.shareAccountId });
    dialog.current?.close();
  }

  const cents = "cents" in result ? result.cents : null;
  const valueLabel = split.mode === "AMOUNT" ? "Betrag" : split.mode === "PERCENT" ? "Prozent" : "Anteil";

  return (
    <dialog ref={dialog} aria-labelledby={prefix + "-title"} onClose={onClose}
      className="m-auto w-[min(44rem,calc(100vw-2rem))] rounded-xl border border-slate-200 p-0 text-slate-900 shadow-xl backdrop:bg-slate-900/30">
      <div className="p-5">
        <h3 id={prefix + "-title"} className="text-base font-semibold">Aufteilen · {title}</h3>
        <p className="mt-1 text-sm text-slate-600">
          {money.format(Math.abs(totalCents) / 100)} auf mehrere Personen. Dein Anteil bleibt auf dem Konto der Zeile; die Anteile der Partner werden
          {totalCents < 0 ? " als Verbindlichkeit" : " als Forderung"} mit diesem Konto als Zweck gebucht – immer am Zahlungstag.
        </p>

        <div className="mt-4 grid gap-3 sm:grid-cols-2">
          <div>
            <label htmlFor={prefix + "-mode"} className="text-xs font-medium text-slate-600">Aufteilung</label>
            <select id={prefix + "-mode"} value={split.mode} onChange={(event) => setMode(event.target.value as SplitMode)} className={`mt-1 ${inputClass}`}>
              {Object.entries(splitModes).map(([key, mode]) => <option key={key} value={key}>{mode.label}</option>)}
            </select>
            <p className="mt-1 text-xs text-slate-500">{splitModes[split.mode].hint}</p>
          </div>
          <div>
            <label htmlFor={prefix + "-share"} className="text-xs font-medium text-slate-600">Konto für die Anteile der Partner</label>
            <select id={prefix + "-share"} value={split.shareAccountId} onChange={(event) => setSplit({ ...split, shareAccountId: event.target.value })} className={`mt-1 ${inputClass}`}>
              <option value="">{suggestedShareAccountId ? "Vorschlag verwenden" : "Konto wählen…"}</option>
              {unavailable.some((option) => option.id === split.shareAccountId) && <option value={split.shareAccountId}>{unavailable.find((option) => option.id === split.shareAccountId)?.label}</option>}
              {shareGroups.map((group) => <optgroup key={group.label} label={group.label}>
                {group.options.map((option) => <option key={option.id} value={option.id}>{option.label}{option.id === suggestedShareAccountId ? " (Vorschlag)" : ""}</option>)}
              </optgroup>)}
            </select>
          </div>
        </div>

        <label className="mt-4 flex items-center gap-2 text-sm">
          <input type="checkbox" checked={Boolean(owner)} onChange={(event) => setOwner(event.target.checked)} className="size-4 accent-emerald-700" />
          Ich trage selbst einen Anteil
        </label>

        <table className="mt-3 w-full text-sm">
          <thead className="text-left text-xs text-slate-500">
            <tr>
              <th scope="col" className="py-1 pr-3 font-medium">Person</th>
              {split.mode !== "EQUAL" && <th scope="col" className="w-32 py-1 pr-3 text-right font-medium">{valueLabel}{splitModes[split.mode].unit && ` (${splitModes[split.mode].unit})`}</th>}
              <th scope="col" className="w-28 py-1 pr-3 text-right font-medium">Betrag</th>
              <th scope="col" className="w-10 py-1"><span className="sr-only">Entfernen</span></th>
            </tr>
          </thead>
          <tbody>
            {split.participants.map((item, index) => {
              const label = item.owner ? "Ich" : `Person ${index + 1}`;
              const amount = cents?.[index];
              return <tr key={item.key} className="border-t border-slate-100 align-top">
                <td className="py-1.5 pr-3">
                  {item.owner
                    ? <span className="inline-block py-2 font-medium">Ich <span className="font-normal text-slate-500">(Zahler · erhält Rundungscent zuerst)</span></span>
                    : <PartnerCombobox label={`${label}: Partner`} partners={partners} pending={otherPending} value={item.partner} onChange={(partner) => update(item.key, { partner })} />}
                </td>
                {split.mode !== "EQUAL" && <td className="py-1.5 pr-3">
                  {split.mode === "AMOUNT" && item.owner
                    ? <span className="block py-2 text-right text-slate-500">Rest</span>
                    : <input aria-label={`${label}: ${valueLabel}`} inputMode="decimal" autoComplete="off" value={item.value} placeholder={split.mode === "AMOUNT" ? "0,00" : split.mode === "PERCENT" ? "0" : "1"}
                      onChange={(event) => update(item.key, { value: event.target.value })} className={`${inputClass} text-right tabular-nums`} />}
                </td>}
                <td className="py-1.5 pr-3 text-right tabular-nums"><span className="inline-block py-2">{amount === undefined ? "–" : money.format(Math.abs(amount) / 100)}</span></td>
                <td className="py-1.5 text-right">
                  {!item.owner && <button type="button" aria-label={`${label} entfernen`} onClick={() => setSplit({ ...split, participants: split.participants.filter((other) => other.key !== item.key) })}
                    className="rounded-lg px-2 py-2 text-slate-400 hover:bg-red-50 hover:text-red-700">✕</button>}
                </td>
              </tr>;
            })}
          </tbody>
          {cents && <tfoot>
            <tr className="border-t-2 border-slate-300 font-semibold">
              <th scope="row" colSpan={split.mode === "EQUAL" ? 1 : 2} className="py-2 pr-3 text-left">{split.participants.length} Personen</th>
              <td className="py-2 pr-3 text-right tabular-nums">{money.format(Math.abs(totalCents) / 100)}</td>
              <td />
            </tr>
          </tfoot>}
        </table>

        <div className="mt-2 flex flex-wrap gap-3">
          <button type="button" onClick={() => add([null])} disabled={split.participants.length >= MAX_SPLIT_PARTICIPANTS} className="rounded-lg px-2 py-1.5 text-sm text-emerald-700 hover:bg-emerald-50">+ Person</button>
          {missingDefaults.length > 0 && <button type="button" onClick={() => add(missingDefaults)} className="rounded-lg px-2 py-1.5 text-sm text-emerald-700 hover:bg-emerald-50">
            + Projektteilnehmer ({missingDefaults.length})
          </button>}
        </div>

        {"error" in result && <p className="mt-3 text-sm text-amber-800">{result.error}</p>}
        {error && <p role="alert" className="mt-3 text-sm text-red-700">{error}</p>}

        <div className="mt-5 flex flex-wrap gap-3">
          <button type="button" onClick={apply} className={buttonClass}>Übernehmen</button>
          <button type="button" onClick={() => dialog.current?.close()} className={secondaryClass}>Abbrechen</button>
          {initial && <button type="button" onClick={() => { onRemove(); dialog.current?.close(); }} className="ml-auto rounded-lg px-3 py-2.5 text-sm text-red-700 hover:bg-red-50">
            Aufteilung entfernen
          </button>}
        </div>
      </div>
    </dialog>
  );
}
