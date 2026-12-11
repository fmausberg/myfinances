"use client";

import { useId, useRef, useState, useTransition, type FormEvent } from "react";
import Link from "next/link";
import { useRouter } from "next/navigation";
import { bookingAccountTypeLabels } from "@/lib/booking-account-types";
import {
  accrualAccountTypes, accrualCase, accrualCases, formatMonth, monthCount, MAX_SPREAD_MONTHS, parseMonth, spreadMonthly, toCents,
  type AccrualCase, type EditorSplit, type LineService, type PostingAccountOption,
} from "@/lib/journal";
import { purposeAccountTypes, splitShareAccountTypes } from "@/lib/split";
import { SplitDialog, evaluateSplit, participantRow, type RowSplit } from "./split-dialog";
import type { PartnerChoice, PartnerOption } from "@/lib/partner-choice";
import type { ProjectOption } from "@/lib/project";
import type { AmountMode, JournalSuggestion } from "@/lib/journal-suggestions";
import { PartnerCombobox } from "@/components/partner-combobox";
import { createJournal, deleteJournal, saveJournal } from "../actions";

const inputClass = "w-full rounded-lg border border-slate-300 bg-white px-3 py-2 text-sm outline-none focus:border-emerald-600 focus:ring-2 focus:ring-emerald-100";
const amountClass = `${inputClass} text-right tabular-nums`;
const buttonClass = "rounded-lg bg-emerald-700 px-4 py-2.5 text-sm font-semibold text-white hover:bg-emerald-800 disabled:opacity-50";
const secondaryClass = "rounded-lg border border-slate-300 px-4 py-2.5 text-sm hover:bg-slate-50 disabled:opacity-50";

type ServiceMode = "payment" | "day" | "spread";
type Row = {
  key: number; accountId: string; debit: string; credit: string; description: string; partner: PartnerChoice; projectId: string;
  /** Leistungsdatum; the inputs of every mode are kept while switching. */
  serviceMode: ServiceMode; serviceDay: string; spreadFrom: string; spreadTo: string;
  /** Zweck of a receivable or liability line; "" for none. */
  purposeAccountId: string;
  /** Aufteilen on the owner and partners. */
  split: RowSplit | null;
};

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
function makeRow(cents: number, fields: Partial<Omit<Row, "key" | "debit" | "credit">>): Row {
  return {
    key: nextKey++, accountId: "", description: "", partner: null, projectId: "", serviceMode: "payment", serviceDay: "", spreadFrom: "", spreadTo: "",
    purposeAccountId: "", split: null,
    ...fields,
    debit: cents > 0 ? formatInput(cents) : "", credit: cents < 0 ? formatInput(cents) : "",
  };
}

/** ("2026-09-10", 1) -> "2026-10" */
function shiftMonth(day: string, months: number) {
  const [year, month] = day.split("-").map(Number);
  const index = year * 12 + month - 1 + months;
  return formatMonth({ year: Math.floor(index / 12), month: (index % 12) + 1 });
}

const isDay = (value: string) => /^\d{4}-\d{2}-\d{2}$/.test(value);

/**
 * Splits a row into dated pieces as saveOwnedJournal does; day null is the
 * payment day. Null when the Leistungsdatum is incomplete or invalid.
 */
function rowPieces(row: Row, cents: number, paymentDay: string | null, accrualOn: boolean): { day: string | null; cents: number }[] | null {
  const onDay = (day: string) => (day === paymentDay ? null : day);
  if (!paymentDay || !accrualOn || row.serviceMode === "payment") return [{ day: null, cents }];
  if (row.serviceMode === "day") return isDay(row.serviceDay) ? [{ day: onDay(row.serviceDay), cents }] : null;
  const from = parseMonth(row.spreadFrom);
  const to = parseMonth(row.spreadTo);
  if (!from || !to) return null;
  const count = monthCount(from, to);
  if (count < 1 || count > MAX_SPREAD_MONTHS || (cents !== 0 && Math.abs(cents) < count)) return null;
  return spreadMonthly(cents, from, to).map((share) => ({ day: onDay(share.day), cents: share.cents }));
}

function servicePayload(row: Row): LineService {
  if (row.serviceMode === "day") return { date: row.serviceDay };
  if (row.serviceMode === "spread") return { from: row.spreadFrom, to: row.spreadTo };
  return null;
}

const partnerKey = (partner: PartnerChoice) => (!partner ? "" : "id" in partner ? `id:${partner.id}` : `new:${partner.type}:${partner.name.trim().toLocaleLowerCase("de-DE")}`);
const caseOrder = Object.keys(accrualCases) as AccrualCase[];

type PreviewLine = { label: string; partner: string | null; project: string | null; cents: number };
type EditorLine = {
  accountId: string; amount: string; description: string | null; partnerId: string | null; projectId: string | null; service: LineService;
  purposeAccountId?: string | null; split?: EditorSplit | null;
};

/** Stored split -> dialog state; values use a comma for editing. */
function rowSplitFrom(split: EditorSplit): RowSplit {
  return {
    mode: split.mode, shareAccountId: split.shareAccountId, seed: split.seed,
    participants: split.shares.map((share) => participantRow({
      owner: share.partnerId === null, partner: share.partnerId ? { id: share.partnerId } : null, value: share.value?.replace(".", ",") ?? "",
    })),
  };
}

function splitPayload(split: RowSplit, suggestedShareAccountId: string | null) {
  return {
    mode: split.mode, shareAccountId: split.shareAccountId || suggestedShareAccountId || "", seed: split.seed,
    shares: split.participants.map((item) => (item.owner ? { owner: true, value: item.value } : { partner: item.partner, value: item.value })),
  };
}

export function JournalEditor({
  journalId, date, currency, description, descriptionPlaceholder, transactionLine, paymentDay, accrualAccounts, accrualSuggestions, shareSuggestions, projectParticipants,
  lines, partners, projects, defaultPartnerId, options, unavailable, backHref, suggestions = [],
}: {
  /** Null while a journal without a transaction is being created. */
  journalId: string | null;
  /** Buchungsdatum ("YYYY-MM-DD") of a journal without a transaction, which the user picks; null for transaction journals. */
  date: string | null;
  currency: string;
  description: string | null;
  descriptionPlaceholder: string;
  /** Mirrors the transaction; amount is signed with dot separator, e.g. "-12.50". */
  transactionLine: { accountLabel: string; amount: string } | null;
  /** Date of the transaction ("YYYY-MM-DD"); null for journals without a transaction, which cannot be accrued. */
  paymentDay: string | null;
  /** Saved clearing account per accrual case. */
  accrualAccounts: Partial<Record<AccrualCase, string>>;
  accrualSuggestions: Record<AccrualCase, string | null>;
  /** Default account for the partners' shares of a split Soll line (receivable) and Haben line (liability). */
  shareSuggestions: { debit: string | null; credit: string | null };
  /** Teilnehmer per project id, preselected when a line of the project is split. */
  projectParticipants: Record<string, string[]>;
  lines: EditorLine[];
  /** Counter lines of similar earlier bookings, best first; only for a transaction journal without counter lines. */
  suggestions?: JournalSuggestion[];
  partners: PartnerOption[];
  /** All projects in tree order; closed ones are only offered where already assigned. */
  projects: ProjectOption[];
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
  // Without a transaction the journal stands alone: it has its own date and must balance.
  const free = !transactionLine;
  const [bookingDay, setBookingDay] = useState(date ?? "");
  // Note (Text) of a counter line, edited in a modal dialog since it is rarely needed.
  const noteDialog = useRef<HTMLDialogElement>(null);
  const [note, setNote] = useState<{ key: number; index: number; draft: string } | null>(null);
  const fixedCents = transactionLine ? toCents(transactionLine.amount) : 0;
  const defaultPartner: PartnerChoice = defaultPartnerId ? { id: defaultPartnerId } : null;
  // Defaults: the month before the payment (fees charged in arrears), or the twelve months after it.
  const serviceDefaults = paymentDay ? { serviceDay: previousMonthEnd(paymentDay), spreadFrom: shiftMonth(paymentDay, 1), spreadTo: shiftMonth(paymentDay, 12) } : {};
  const rowsFrom = (source: EditorLine[]) => source.map((line) => makeRow(toCents(line.amount), {
    ...serviceDefaults, accountId: line.accountId, description: line.description ?? "", partner: line.partnerId ? { id: line.partnerId } : null,
    projectId: line.projectId ?? "", purposeAccountId: line.purposeAccountId ?? "", split: line.split ? rowSplitFrom(line.split) : null,
    ...(line.service && "date" in line.service ? { serviceMode: "day" as const, serviceDay: line.service.date } : {}),
    ...(line.service && "from" in line.service ? { serviceMode: "spread" as const, spreadFrom: line.service.from, spreadTo: line.service.to } : {}),
  }));
  // A fresh journal starts with one counter line that balances the transaction, a free one with a Soll and a Haben line.
  const defaultRows = () => (free ? [makeRow(0, {}), makeRow(0, {})] : [makeRow(-fixedCents, { ...serviceDefaults, partner: defaultPartner })]);
  // Without saved lines the best suggestion prefills the editor; nothing is stored until the user saves.
  const [suggestionIndex, setSuggestionIndex] = useState<number | null>(!lines.length && suggestions.length ? 0 : null);
  const initialLines = lines.length ? lines : suggestions[0]?.lines ?? [];
  const [rows, setRows] = useState<Row[]>(() => (initialLines.length ? rowsFrom(initialLines) : defaultRows()));
  // Aufteilen: the row whose split dialog is open.
  const [splitKey, setSplitKey] = useState<number | null>(null);
  // New partners chosen in some row or split, offered in the other rows as well.
  const pendingPartners = rows.flatMap((row) => [
    ...(row.partner && !("id" in row.partner) ? [row.partner] : []),
    ...(row.split?.participants.flatMap((item) => (item.partner && !("id" in item.partner) ? [item.partner] : [])) ?? []),
  ]);
  const partnerNames = new Map(partners.map((partner) => [partner.id, partner.name]));
  const partnerName = (partner: PartnerChoice) => (!partner ? null : "id" in partner ? partnerNames.get(partner.id) ?? null : partner.name);
  const projectLabels = new Map(projects.map((project) => [project.id, project.label]));
  const projectName = (id: string) => (id ? projectLabels.get(id) ?? null : null);
  const showProjects = projects.length > 0;

  const [accrualOn, setAccrualOn] = useState(initialLines.some((line) => line.service));
  function chooseSuggestion(index: number | null) {
    setSuggestionIndex(index);
    const chosen = index === null ? null : suggestions[index];
    setRows(chosen ? rowsFrom(chosen.lines) : defaultRows());
    setAccrualOn(Boolean(chosen?.lines.some((line) => line.service)));
  }
  const showService = Boolean(paymentDay) && accrualOn;

  const money = new Intl.NumberFormat("de-DE", { style: "currency", currency });
  const parsed = rows.map((row) => ({ debit: parseInput(row.debit), credit: parseInput(row.credit) }));
  const invalid = parsed.some((row) => row.debit === null || row.credit === null);
  const debitTotal = Math.max(fixedCents, 0) + parsed.reduce((sum, row) => sum + (row.debit ?? 0), 0);
  const creditTotal = Math.max(-fixedCents, 0) + parsed.reduce((sum, row) => sum + (row.credit ?? 0), 0);
  const difference = debitTotal - creditTotal;
  const balanced = !invalid && difference === 0 && rows.some((row) => row.accountId);
  const outgoing = fixedCents < 0;
  const labels = new Map([...options, ...unavailable].map((option) => [option.id, option.label]));
  const typeOf = new Map(options.map((option) => [option.id, option.type]));
  const purposeOptions = options.filter((option) => purposeAccountTypes.includes(option.type));
  const purposeGroups = Object.entries(bookingAccountTypeLabels)
    .map(([type, label]) => ({ label, options: purposeOptions.filter((option) => option.type === type) }))
    .filter((group) => group.options.length);
  const canSplit = (row: Row) => purposeAccountTypes.includes(typeOf.get(row.accountId)!);
  const hasPurpose = (row: Row) => splitShareAccountTypes.includes(typeOf.get(row.accountId)!);
  const shareSuggestion = (cents: number) => (cents < 0 ? shareSuggestions.credit : shareSuggestions.debit);

  // Mirrors saveOwnedJournal: one accrual journal per service day, clearing per day and partner, one account per case.
  const rowCents = parsed.map((row) => (row.debit ?? 0) - (row.credit ?? 0));
  // Aufteilen: cents per participant, or why the split is not complete; only the owner's share takes the Leistungsdatum.
  const splitResults = rows.map((row, index) => (row.split ? evaluateSplit(row.split, rowCents[index]) : null));
  const splitErrors = rows.map((row, index) => {
    const result = splitResults[index];
    if (!row.split || !result) return null;
    if (!canSplit(row)) return "Aufteilen ist nur auf Aufwands- und Ertragskonten möglich.";
    if ("error" in result) return result.error;
    return row.split.shareAccountId || shareSuggestion(rowCents[index]) ? null : "Bitte wähle das Konto für die Anteile der Partner.";
  });
  const ownCents = rows.map((row, index) => {
    const result = splitResults[index];
    if (!row.split || !result || "error" in result) return rowCents[index];
    const owner = row.split.participants.findIndex((item) => item.owner);
    return owner >= 0 ? result.cents[owner] : 0;
  });
  const piecesByRow = rows.map((row, index) => rowPieces(row, ownCents[index], paymentDay, accrualOn));
  const serviceInvalid = piecesByRow.some((pieces) => pieces === null);
  const directLines: PreviewLine[] = [];
  const serviceDays = new Map<string, { lines: PreviewLine[]; clearings: Map<string, { partner: string | null; project: string | null; cents: number }>; net: number }>();
  rows.forEach((row, index) => {
    const result = splitResults[index];
    if (row.split && result && "cents" in result) {
      const shareLabel = labels.get(row.split.shareAccountId || shareSuggestion(rowCents[index]) || "") ?? "Konto wählen…";
      row.split.participants.forEach((item, position) => {
        if (!item.owner && result.cents[position] !== 0) {
          directLines.push({ label: shareLabel, partner: partnerName(item.partner), project: projectName(row.projectId), cents: result.cents[position] });
        }
      });
    }
    for (const piece of piecesByRow[index] ?? []) {
      if (piece.cents === 0) continue;
      const line = { label: labels.get(row.accountId) ?? "Konto wählen…", partner: partnerName(row.partner), project: projectName(row.projectId), cents: piece.cents };
      if (!piece.day) {
        directLines.push(line);
        continue;
      }
      const group = serviceDays.get(piece.day) ?? { lines: [] as PreviewLine[], clearings: new Map<string, { partner: string | null; project: string | null; cents: number }>(), net: 0 };
      group.lines.push(line);
      group.net += piece.cents;
      const key = `${partnerKey(row.partner)}|${row.projectId}`;
      const clearing = group.clearings.get(key) ?? { partner: line.partner, project: line.project, cents: 0 };
      clearing.cents += piece.cents;
      group.clearings.set(key, clearing);
      serviceDays.set(piece.day, group);
    }
  });
  const dayGroups = [...serviceDays].sort(([a], [b]) => a.localeCompare(b)).map(([day, group]) => {
    const clearings = [...group.clearings.values()].filter((clearing) => clearing.cents !== 0);
    return { day, lines: group.lines, clearings, accrual: paymentDay && clearings.length ? accrualCase(group.net > 0, day, paymentDay) : null };
  });
  const usedCases = caseOrder.filter((key) => dayGroups.some((group) => group.accrual === key));

  // A case without a choice follows the suggestion; saved accounts that match it keep following it.
  const [clearingChoices, setClearingChoices] = useState<Partial<Record<AccrualCase, string>>>(() =>
    Object.fromEntries(Object.entries(accrualAccounts).filter(([key, id]) => id !== accrualSuggestions[key as AccrualCase])));
  const clearingIdFor = (key: AccrualCase) => clearingChoices[key] ?? accrualSuggestions[key] ?? "";
  const clearingOptions = options.filter((option) => accrualAccountTypes.includes(option.type));
  const clearingGroups = Object.entries(bookingAccountTypeLabels)
    .map(([type, label]) => ({ label, options: clearingOptions.filter((option) => option.type === type) }))
    .filter((group) => group.options.length);
  const preview = paymentDay && transactionLine && dayGroups.length > 0 && usedCases.every((key) => clearingIdFor(key)) ? [
    ...dayGroups.map((group) => ({
      day: group.day, title: "Leistung",
      lines: [...group.lines, ...group.clearings.map((clearing) => ({
        label: labels.get(clearingIdFor(group.accrual!)) ?? "", partner: clearing.partner, project: clearing.project, cents: -clearing.cents,
      }))],
    })),
    {
      day: paymentDay, title: "Zahlung",
      lines: [
        { label: transactionLine.accountLabel, partner: null, project: null, cents: fixedCents },
        ...directLines,
        ...dayGroups.flatMap((group) => group.clearings.map((clearing) => ({
          label: `${labels.get(clearingIdFor(group.accrual!)) ?? ""} (Leistung ${formatDay(group.day)})`, partner: clearing.partner, project: clearing.project, cents: clearing.cents,
        }))),
      ],
    },
  ].sort((a, b) => a.day.localeCompare(b.day)) : null;

  const groups = Object.entries(bookingAccountTypeLabels)
    .map(([type, label]) => ({ label, options: options.filter((option) => option.type === type) }))
    .filter((group) => group.options.length);

  function update(key: number, patch: Partial<Row>) {
    setRows((current) => current.map((row) => (row.key === key ? { ...row, ...patch } : row)));
  }
  function addRow(cents = 0) {
    // A new row takes over the Leistungsdatum and the project of the last one, e.g. for the next salary component.
    setRows((current) => {
      const last = current.at(-1);
      const service = last ? { serviceMode: last.serviceMode, serviceDay: last.serviceDay, spreadFrom: last.spreadFrom, spreadTo: last.spreadTo, projectId: last.projectId } : {};
      return [...current, makeRow(cents, { ...serviceDefaults, ...service, partner: defaultPartner })];
    });
  }
  function balance() {
    // Puts the remaining difference on the last row without an amount, or on a new row.
    const target = rows.findLast((row) => !row.debit && !row.credit);
    const fill = { debit: difference < 0 ? formatInput(difference) : "", credit: difference > 0 ? formatInput(difference) : "" };
    if (target) update(target.key, fill);
    else addRow(-difference);
  }
  function openNote(key: number, index: number) {
    setNote({ key, index, draft: rows.find((row) => row.key === key)?.description ?? "" });
    noteDialog.current?.showModal();
  }
  function saveNote(draft: string) {
    if (note) update(note.key, { description: draft.trim() });
    noteDialog.current?.close();
  }
  function toggleAccrual(on: boolean) {
    setAccrualOn(on);
    // Switching on with no deviating row moves all rows to the default service day.
    if (on && rows.every((row) => row.serviceMode === "payment")) setRows((current) => current.map((row) => ({ ...row, serviceMode: "day" })));
  }
  function chooseClearing(key: AccrualCase, id: string) {
    setClearingChoices((current) => {
      const next = { ...current };
      if (id) next[key] = id;
      else delete next[key];
      return next;
    });
  }
  function spreadHint(index: number) {
    const pieces = piecesByRow[index];
    if (!pieces) return null;
    const first = Math.abs(pieces[0]?.cents ?? 0);
    const last = Math.abs(pieces.at(-1)?.cents ?? 0);
    if (!first) return `${pieces.length} Monate, jeweils zum Monatsultimo`;
    return first === last
      ? `${pieces.length} × ${money.format(first / 100)}, jeweils zum Monatsultimo`
      : `${pieces.length} Monate: ${money.format(first / 100)} bis ${money.format(last / 100)}, jeweils zum Monatsultimo`;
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
    const broken = splitErrors.findIndex(Boolean);
    if (broken >= 0) {
      setError(`Zeile ${broken + 1}: ${splitErrors[broken]}`);
      return;
    }
    const payload = {
      description: text,
      ...(free ? { date: bookingDay } : {}),
      lines: rows.map((row, index) => ({
        accountId: row.accountId, debit: row.debit, credit: row.credit, description: row.description, partner: row.partner, projectId: row.projectId,
        service: showService ? servicePayload(row) : null,
        purposeAccountId: !row.split && hasPurpose(row) ? row.purposeAccountId : "",
        split: row.split ? splitPayload(row.split, shareSuggestion(rowCents[index])) : null,
      })),
      accrualAccounts: showService ? Object.fromEntries(usedCases.map((key) => [key, clearingIdFor(key)])) : null,
    };
    if (!journalId) {
      setError("");
      startTransition(async () => {
        try {
          const result = await createJournal(payload);
          if (result.error !== undefined) setError(result.error);
          else router.push(`/journal/${result.id}`);
        } catch {
          setError("Die Änderung ist fehlgeschlagen. Bitte lade die Seite neu und versuche es erneut.");
        }
      });
      return;
    }
    run(() => saveJournal(journalId, payload), () => { router.refresh(); });
  }
  function discard() {
    const question = free ? "Buchungssatz löschen?" : "Buchungssatz verwerfen? Die Transaktion ist danach wieder ungebucht.";
    if (pending || !journalId || !window.confirm(question)) return;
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
      {free && <p className="text-sm text-slate-600">
        Ein Buchungssatz ohne Transaktion bucht ohne Geldfluss, z. B. <strong>Forderung an Ertrag</strong> am Tag einer Dienstreise mit dem Arbeitgeber als Partner.
        Geht das Geld ein, buchst du in der Transaktion gegen dieselbe Forderung. Soll und Haben müssen übereinstimmen.
      </p>}
      {free && <div className="mt-4 max-w-xs">
        <label htmlFor={prefix + "-date"} className="text-sm font-medium">Buchungsdatum</label>
        <input id={prefix + "-date"} type="date" required value={bookingDay} onChange={(event) => setBookingDay(event.target.value)} disabled={pending} className={`mt-1 ${inputClass}`} />
      </div>}
      <fieldset disabled={pending} className="disabled:opacity-60">
        {suggestions.length > 0 && <SuggestionBanner
          suggestions={suggestions} index={suggestionIndex} onChoose={chooseSuggestion} labels={labels} money={money}
        />}
        <div className="mt-4 overflow-x-auto">
          <table className={`w-full text-sm ${showService ? (showProjects ? "min-w-[1400px]" : "min-w-[1200px]") : showProjects ? "min-w-[1160px]" : "min-w-[960px]"}`}>
            <thead className="text-left text-xs text-slate-500">
              <tr>
                <th scope="col" className="py-2 pr-3 font-medium">Konto</th>
                <th scope="col" className={`${showService ? "w-[17%]" : "w-[22%]"} py-2 pr-3 font-medium`}>Partner</th>
                {showProjects && <th scope="col" className={`${showService ? "w-[15%]" : "w-[18%]"} py-2 pr-3 font-medium`}>Projekt</th>}
                {showService && <th scope="col" className="w-80 py-2 pr-3 font-medium">Leistungsdatum</th>}
                <th scope="col" className="w-32 py-2 pr-3 text-right font-medium">Soll ({currency})</th>
                <th scope="col" className="w-32 py-2 pr-3 text-right font-medium">Haben ({currency})</th>
                <th scope="col" className="w-28 py-2"><span className="sr-only">Aufteilen, Notiz und Aktionen</span></th>
              </tr>
            </thead>
            <tbody>
              {transactionLine && <tr className="border-t border-slate-200 bg-slate-50 align-middle">
                <td className="px-3 py-2.5 font-medium">{transactionLine.accountLabel} <span className="ml-1 rounded bg-slate-200 px-1.5 py-0.5 text-xs font-normal text-slate-600">aus Transaktion</span></td>
                <td className="px-3 py-2.5 text-slate-500">{partnerName(defaultPartner)}</td>
                {showProjects && <td />}
                {showService && paymentDay && <td className="px-3 py-2.5 text-slate-500">{formatDay(paymentDay)} (Zahlung)</td>}
                <td className="px-3 py-2.5 text-right tabular-nums">{fixedCents > 0 ? money.format(fixedCents / 100) : ""}</td>
                <td className="px-3 py-2.5 text-right tabular-nums">{fixedCents < 0 ? money.format(-fixedCents / 100) : ""}</td>
                <td />
              </tr>}
              {rows.map((row, index) => {
                const label = `Zeile ${index + 1}`;
                const rowParsed = parsed[index];
                const serviceError = piecesByRow[index] === null;
                return <tr key={row.key} className="border-t border-slate-100 align-top">
                  <td className="py-2 pr-3">
                    <select aria-label={`${label}: Konto`} value={row.accountId} onChange={(event) => update(row.key, { accountId: event.target.value })} className={inputClass}>
                      <option value="">Konto wählen…</option>
                      {unavailable.length > 0 && <optgroup label="Nicht mehr bebuchbar">{unavailable.map((option) => <option key={option.id} value={option.id}>{option.label}</option>)}</optgroup>}
                      {groups.map((group) => <optgroup key={group.label} label={group.label}>
                        {group.options.map((option) => <option key={option.id} value={option.id}>{option.label}</option>)}
                      </optgroup>)}
                    </select>
                    {!row.split && hasPurpose(row) && <select aria-label={`${label}: Zweck`} title="Wofür die Forderung oder Verbindlichkeit entstanden ist, z. B. Restaurant"
                      value={row.purposeAccountId} onChange={(event) => update(row.key, { purposeAccountId: event.target.value })} className={`mt-1 ${inputClass} text-xs`}>
                      <option value="">Zweck: keiner (z. B. Zahlung)</option>
                      {row.purposeAccountId && !purposeOptions.some((option) => option.id === row.purposeAccountId) && <option value={row.purposeAccountId}>Zweck: {labels.get(row.purposeAccountId) ?? "Unbekanntes Konto"}</option>}
                      {purposeGroups.map((group) => <optgroup key={group.label} label={group.label}>
                        {group.options.map((option) => <option key={option.id} value={option.id}>Zweck: {option.label}</option>)}
                      </optgroup>)}
                    </select>}
                    {row.split && <SplitSummary split={row.split} result={splitResults[index]} error={splitErrors[index]} money={money}
                      partnerName={partnerName} onEdit={() => setSplitKey(row.key)} />}
                  </td>
                  <td className="py-2 pr-3">
                    <PartnerCombobox label={`${label}: Partner`} partners={partners} pending={pendingPartners} value={row.partner} onChange={(partner) => update(row.key, { partner })} />
                  </td>
                  {showProjects && <td className="py-2 pr-3">
                    <select aria-label={`${label}: Projekt`} value={row.projectId} onChange={(event) => update(row.key, { projectId: event.target.value })} className={inputClass}>
                      <option value="">Kein Projekt</option>
                      {projects.filter((project) => !project.closed || project.id === row.projectId).map((project) => <option key={project.id} value={project.id}>
                        {"\u00a0\u00a0".repeat(project.depth)}{project.label.split(" › ").at(-1)}{project.closed ? " (abgeschlossen)" : ""}
                      </option>)}
                    </select>
                  </td>}
                  {showService && <td className="py-2 pr-3">
                    <select aria-label={`${label}: Leistungsdatum`} value={row.serviceMode} onChange={(event) => update(row.key, { serviceMode: event.target.value as ServiceMode })} className={inputClass}>
                      <option value="payment">Zahlungsdatum</option>
                      <option value="day">Abweichendes Datum</option>
                      <option value="spread">Gleichmäßig verteilen</option>
                    </select>
                    {row.serviceMode === "day" && <input type="date" aria-label={`${label}: Abweichendes Leistungsdatum`} aria-invalid={serviceError} value={row.serviceDay}
                      onChange={(event) => update(row.key, { serviceDay: event.target.value })} className={`mt-1 ${inputClass} ${serviceError ? "border-red-400" : ""}`} />}
                    {row.serviceMode === "spread" && <>
                      <div className="mt-1 flex items-center gap-1">
                        <input type="month" aria-label={`${label}: Verteilen ab Monat`} aria-invalid={serviceError} placeholder="JJJJ-MM" value={row.spreadFrom}
                          onChange={(event) => update(row.key, { spreadFrom: event.target.value })} className={`${inputClass} min-w-0 px-2 ${serviceError ? "border-red-400" : ""}`} />
                        <span aria-hidden="true" className="text-slate-400">–</span>
                        <input type="month" aria-label={`${label}: Verteilen bis Monat`} aria-invalid={serviceError} placeholder="JJJJ-MM" value={row.spreadTo}
                          onChange={(event) => update(row.key, { spreadTo: event.target.value })} className={`${inputClass} min-w-0 px-2 ${serviceError ? "border-red-400" : ""}`} />
                      </div>
                      <p className={`mt-1 text-xs ${serviceError ? "text-red-700" : "text-slate-500"}`}>
                        {serviceError ? `Bitte gib einen gültigen Zeitraum von höchstens ${MAX_SPREAD_MONTHS} Monaten an.` : spreadHint(index)}
                      </p>
                    </>}
                  </td>}
                  <td className="py-2 pr-3"><input aria-label={`${label}: Soll`} aria-invalid={rowParsed.debit === null} inputMode="decimal" autoComplete="off" placeholder="0,00" value={row.debit}
                    onChange={(event) => update(row.key, { debit: event.target.value, ...(event.target.value ? { credit: "" } : {}) })} className={`${amountClass} ${rowParsed.debit === null ? "border-red-400" : ""}`} /></td>
                  <td className="py-2 pr-3"><input aria-label={`${label}: Haben`} aria-invalid={rowParsed.credit === null} inputMode="decimal" autoComplete="off" placeholder="0,00" value={row.credit}
                    onChange={(event) => update(row.key, { credit: event.target.value, ...(event.target.value ? { debit: "" } : {}) })} className={`${amountClass} ${rowParsed.credit === null ? "border-red-400" : ""}`} /></td>
                  <td className="whitespace-nowrap py-2 text-right">
                    <button type="button" aria-label={`${label}: ${row.split ? "Aufteilung bearbeiten" : "Aufteilen"}`} aria-haspopup="dialog" disabled={!row.split && !canSplit(row)}
                      title={row.split ? "Aufteilung bearbeiten" : canSplit(row) ? "Auf mehrere Personen aufteilen" : "Aufteilen ist auf Aufwands- und Ertragskonten möglich"}
                      onClick={() => setSplitKey(row.key)}
                      className={`rounded-lg px-2 py-2 hover:bg-slate-100 disabled:opacity-30 disabled:hover:bg-transparent ${row.split ? "text-emerald-700" : "text-slate-400 hover:text-slate-700"}`}>
                      <svg aria-hidden="true" width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.8" strokeLinecap="round" strokeLinejoin="round">
                        <circle cx="9" cy="8" r="3" /><path d="M3 20a6 6 0 0 1 12 0" /><circle cx="17" cy="9" r="2.5" /><path d="M16 14.5a5 5 0 0 1 5 5.5" />
                      </svg>
                    </button>
                    <button type="button" aria-label={`${label}: Notiz ${row.description.trim() ? "bearbeiten (vorhanden)" : "hinzufügen"}`} aria-haspopup="dialog"
                      title={row.description.trim() ? `Notiz: ${row.description.trim()}` : "Notiz hinzufügen"} onClick={() => openNote(row.key, index)}
                      className={`relative rounded-lg px-2 py-2 hover:bg-slate-100 ${row.description.trim() ? "text-emerald-700" : "text-slate-400 hover:text-slate-700"}`}>
                      <svg aria-hidden="true" width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.8" strokeLinecap="round" strokeLinejoin="round">
                        <path d="M14 3H6a2 2 0 0 0-2 2v14a2 2 0 0 0 2 2h12a2 2 0 0 0 2-2V9z" /><path d="M14 3v6h6" /><path d="M8 13h8M8 17h5" />
                      </svg>
                      {row.description.trim() && <span aria-hidden="true" className="absolute right-1 top-1 size-2 rounded-full bg-emerald-600 ring-2 ring-white" />}
                    </button>
                    <button type="button" aria-label={`${label} entfernen`} title="Zeile entfernen" onClick={() => setRows((current) => current.filter((item) => item.key !== row.key))}
                      className="rounded-lg px-2 py-2 text-slate-400 hover:bg-red-50 hover:text-red-700">✕</button>
                  </td>
                </tr>;
              })}
            </tbody>
            <tfoot className="tabular-nums">
              <tr className="border-t-2 border-slate-300 font-semibold">
                <th scope="row" colSpan={2 + (showService ? 1 : 0) + (showProjects ? 1 : 0)} className="py-2.5 pr-3 text-left">Summe</th>
                <td className="py-2.5 pr-6 text-right">{money.format(debitTotal / 100)}</td>
                <td className="py-2.5 pr-6 text-right">{money.format(creditTotal / 100)}</td>
                <td />
              </tr>
            </tfoot>
          </table>
        </div>

        <div className="mt-3 flex flex-wrap items-center gap-3">
          <button type="button" onClick={() => addRow()} className={secondaryClass}>+ Zeile</button>
          {!invalid && difference !== 0 && <button type="button" onClick={balance} className={secondaryClass}>Differenz übernehmen</button>}
          <p role="status" className={`ml-auto rounded-full px-3 py-1 text-xs font-semibold ${invalid ? "bg-red-50 text-red-700" : balanced ? "bg-emerald-50 text-emerald-800" : "bg-amber-50 text-amber-800"}`}>
            {invalid ? "Ungültiger Betrag" : balanced ? "✓ Soll = Haben" : difference !== 0
              ? `Differenz ${money.format(Math.abs(difference) / 100)} im ${difference > 0 ? "Haben" : "Soll"} fehlt`
              : "Konto wählen"}
          </p>
        </div>

        {paymentDay && <div className="mt-6 rounded-lg border border-slate-200 p-4">
          <label className="flex items-center gap-2 text-sm font-medium">
            <input type="checkbox" checked={accrualOn} onChange={(event) => toggleAccrual(event.target.checked)} className="size-4 accent-emerald-700" />
            Abweichendes Leistungsdatum
          </label>
          {accrualOn && <>
            <p className="mt-2 text-sm text-slate-600">
              Wähle je Zeile ein eigenes Leistungsdatum oder verteile den Betrag gleichmäßig auf Monate (gebucht jeweils zum Monatsultimo, Rundungsrest in den ersten Monaten).
              Das Geld fließt weiter am {formatDay(paymentDay)}; dazwischen steht der Betrag auf einem Abgrenzungskonto in der Bilanz.
            </p>
            {usedCases.length > 0 && <div className="mt-3 grid gap-3 sm:grid-cols-2">
              {usedCases.map((key) => {
                const suggested = accrualSuggestions[key];
                const clearingId = clearingIdFor(key);
                return <div key={key}>
                  <label htmlFor={`${prefix}-clearing-${key}`} className="text-xs font-medium text-slate-600">Abgrenzungskonto · {accrualCases[key].hint}</label>
                  <select id={`${prefix}-clearing-${key}`} value={clearingId} onChange={(event) => chooseClearing(key, event.target.value)} className={`mt-1 ${inputClass}`}>
                    <option value="">{suggested ? "Vorschlag verwenden" : "Konto wählen…"}</option>
                    {unavailable.some((option) => option.id === clearingId) && <option value={clearingId}>{labels.get(clearingId)}</option>}
                    {clearingGroups.map((group) => <optgroup key={group.label} label={group.label}>
                      {group.options.map((option) => <option key={option.id} value={option.id}>{option.label}{option.id === suggested ? " (Vorschlag)" : ""}</option>)}
                    </optgroup>)}
                  </select>
                </div>;
              })}
            </div>}
            {!serviceInvalid && dayGroups.length === 0 && <p className="mt-3 text-sm text-amber-800">Keine Zeile hat ein vom Zahlungsdatum abweichendes Leistungsdatum, eine Abgrenzung ist nicht nötig.</p>}
            {serviceInvalid && <p className="mt-3 text-sm text-red-700">Bitte vervollständige die markierten Leistungsdaten.</p>}
            {preview && !serviceInvalid && <AccrualPreview entries={preview} money={money} />}
          </>}
        </div>}

        <div className="mt-6 max-w-2xl">
          <label htmlFor={prefix + "-text"} className="text-sm font-medium">Buchungstext</label>
          <input id={prefix + "-text"} value={text} onChange={(event) => setText(event.target.value)} maxLength={1000} autoComplete="off"
            placeholder={descriptionPlaceholder.slice(0, 120)} className={`mt-1 ${inputClass}`} />
        </div>

        <div className="mt-6 flex flex-wrap gap-3">
          <button type="submit" disabled={free && (!balanced || !bookingDay)} className={buttonClass}>{pending ? "Wird gespeichert…" : balanced || free ? "Buchen" : "Als offen speichern"}</button>
          {journalId && <button type="button" onClick={discard} className="rounded-lg border border-red-200 px-4 py-2.5 text-sm text-red-700 hover:bg-red-50">
            {free ? "Buchungssatz löschen" : "Buchungssatz verwerfen"}
          </button>}
        </div>
      </fieldset>
      <dialog ref={noteDialog} aria-labelledby={prefix + "-note-title"} onClose={() => setNote(null)}
        className="m-auto w-[min(32rem,calc(100vw-2rem))] rounded-xl border border-slate-200 p-0 text-slate-900 shadow-xl backdrop:bg-slate-900/30">
        {note && <div className="p-5">
          <h3 id={prefix + "-note-title"} className="text-base font-semibold">Notiz zu Zeile {note.index + 1}</h3>
          <textarea aria-labelledby={prefix + "-note-title"} autoFocus rows={4} maxLength={200} value={note.draft}
            onChange={(event) => setNote({ ...note, draft: event.target.value })}
            onKeyDown={(event) => { if (event.key === "Enter" && (event.ctrlKey || event.metaKey)) { event.preventDefault(); saveNote(note.draft); } }}
            className={`mt-3 resize-y ${inputClass}`} />
          <p className="mt-1 text-xs text-slate-500">{note.draft.length}/200 Zeichen · Strg+Enter übernimmt</p>
          <div className="mt-4 flex flex-wrap gap-3">
            <button type="button" onClick={() => saveNote(note.draft)} className={buttonClass}>Übernehmen</button>
            <button type="button" onClick={() => noteDialog.current?.close()} className={secondaryClass}>Abbrechen</button>
            {rows.find((row) => row.key === note.key)?.description.trim() && <button type="button" onClick={() => saveNote("")}
              className="ml-auto rounded-lg px-3 py-2.5 text-sm text-red-700 hover:bg-red-50">Notiz entfernen</button>}
          </div>
        </div>}
      </dialog>
      {splitKey !== null && (() => {
        const index = rows.findIndex((row) => row.key === splitKey);
        const row = rows[index];
        if (!row) return null;
        return <SplitDialog
          title={`Zeile ${index + 1}${labels.get(row.accountId) ? ` · ${labels.get(row.accountId)}` : ""}`}
          totalCents={rowCents[index]} money={money} initial={row.split}
          defaultPartnerIds={row.projectId ? projectParticipants[row.projectId] ?? [] : []}
          partners={partners} pendingPartners={pendingPartners} options={options} unavailable={unavailable}
          suggestedShareAccountId={shareSuggestion(rowCents[index])}
          onApply={(split) => update(row.key, { split })}
          onRemove={() => update(row.key, { split: null })}
          onClose={() => setSplitKey(null)}
        />;
      })()}
      {error && <p role="alert" className="mt-4 text-sm text-red-700">{error}</p>}
    </form>
  );
}

/** Who carries how much of a split row, shown below its account. */
function SplitSummary({ split, result, error, money, partnerName, onEdit }: {
  split: RowSplit;
  result: { cents: number[] } | { error: string } | null;
  error: string | null;
  money: Intl.NumberFormat;
  partnerName: (partner: RowSplit["participants"][number]["partner"]) => string | null;
  onEdit: () => void;
}) {
  const cents = result && "cents" in result ? result.cents : null;
  return (
    <button type="button" onClick={onEdit} className={`mt-1 block w-full rounded-lg px-2 py-1 text-left text-xs hover:bg-emerald-50 ${error ? "bg-red-50 text-red-700" : "bg-emerald-50/60 text-emerald-900"}`}>
      <span className="font-medium">Aufgeteilt auf {split.participants.length} {split.participants.length === 1 ? "Person" : "Personen"}</span>
      {error ? <span className="block">{error}</span> : <span className="mt-0.5 grid grid-cols-[auto_minmax(0,1fr)] gap-x-3 leading-5">
        {split.participants.map((item, index) => <span key={index} className="contents">
          <span className="text-right tabular-nums">{cents ? money.format(Math.abs(cents[index]) / 100) : ""}</span>
          <span className="truncate">{item.owner ? "ich" : partnerName(item.partner) ?? "?"}</span>
        </span>)}
      </span>}
    </button>
  );
}

function AccrualPreview({ entries, money }: {
  entries: { day: string; title: string; lines: PreviewLine[] }[];
  money: Intl.NumberFormat;
}) {
  return (
    <div className="mt-4">
      <p className="text-xs font-medium text-slate-600">Wird als {entries.length} Buchungssätze gebucht:</p>
      <div className="mt-2 grid gap-3 md:grid-cols-2 xl:grid-cols-3">
        {entries.map((entry) => <div key={entry.day + entry.title} className="rounded-lg bg-slate-50 p-3">
          <p className="text-xs text-slate-500">{formatDay(entry.day)} · {entry.title}</p>
          <table className="mt-1 w-full text-sm tabular-nums">
            <tbody>
              {[...entry.lines].sort((a, b) => Number(b.cents > 0) - Number(a.cents > 0)).map((line, index) => <tr key={index}>
                <td className="w-14 py-0.5 text-xs text-slate-500">{line.cents > 0 ? "Soll" : "Haben"}</td>
                <td className="py-0.5 pr-3">{line.label}{line.partner && <span className="text-slate-500"> · {line.partner}</span>}{line.project && <span className="text-slate-500"> · {line.project}</span>}</td>
                <td className="py-0.5 text-right">{money.format(Math.abs(line.cents) / 100)}</td>
              </tr>)}
            </tbody>
          </table>
        </div>)}
      </div>
    </div>
  );
}

const amountHints: Record<AmountMode, string> = {
  same: "Beträge unverändert übernommen.",
  single: "Betrag an die Transaktion angepasst.",
  remainder: "Die übrigen Beträge sind übernommen, die Differenz trägt",
  proportional: "Beträge anteilig an die Transaktion angepasst.",
};

/** Which earlier booking prefilled the lines, with the other patterns to choose from. */
function SuggestionBanner({ suggestions, index, onChoose, labels, money }: {
  suggestions: JournalSuggestion[];
  index: number | null;
  onChoose: (index: number | null) => void;
  labels: Map<string, string>;
  money: Intl.NumberFormat;
}) {
  const id = useId();
  const current = index === null ? null : suggestions[index];
  const accounts = (suggestion: JournalSuggestion) => suggestion.lines.map((line) => labels.get(line.accountId)?.split(" › ").at(-1) ?? "?").join(" + ");
  return (
    <div role="status" className={`mt-4 flex flex-wrap items-start justify-between gap-3 rounded-lg border px-4 py-3 text-sm ${current ? "border-sky-200 bg-sky-50 text-sky-950" : "border-slate-200 bg-slate-50 text-slate-700"}`}>
      <div className="min-w-0">
        {current
          ? <>
            <p>
              <span aria-hidden="true">💡 </span>Vorschlag nach{" "}
              <Link href={`/journal/${current.sourceJournalId}`} target="_blank" className="font-medium underline hover:no-underline">Buchungssatz Nr. {current.sourceJournalNumber}</Link>{" "}
              vom {formatDay(current.sourceDate)} ({money.format(Number(current.sourceAmount))}{current.counterpartyName ? ` · ${current.counterpartyName}` : ""})
              {current.occurrences > 1 && <> · {current.occurrences}× so gebucht</>}
            </p>
            <p className="mt-1 text-xs text-sky-900">
              {amountHints[current.amountMode]}
              {current.amountMode === "remainder" && current.remainderAccountId && <> <strong>{labels.get(current.remainderAccountId)}</strong>.</>}
              {" "}Bitte prüfen und speichern.
            </p>
          </>
          : <p>{suggestions.length === 1 ? "Ein Vorschlag" : `${suggestions.length} Vorschläge`} aus ähnlichen Buchungen verfügbar.</p>}
      </div>
      <div className="flex items-center gap-2">
        {(suggestions.length > 1 || !current) && <>
          <label htmlFor={id} className="sr-only">Vorlage</label>
          <select id={id} value={index ?? ""} onChange={(event) => onChoose(event.target.value === "" ? null : Number(event.target.value))}
            className="max-w-xs rounded-lg border border-slate-300 bg-white px-2 py-1.5 text-xs">
            {suggestions.map((suggestion, position) => <option key={suggestion.sourceJournalId} value={position}>
              {accounts(suggestion)} · Nr. {suggestion.sourceJournalNumber} vom {formatDay(suggestion.sourceDate)}
            </option>)}
            <option value="">Ohne Vorschlag</option>
          </select>
        </>}
        {current && suggestions.length === 1 && <button type="button" onClick={() => onChoose(null)} className="rounded-lg px-2 py-1.5 text-xs text-sky-900 hover:bg-sky-100">Verwerfen</button>}
      </div>
    </div>
  );
}
