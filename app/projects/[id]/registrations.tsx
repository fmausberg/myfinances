"use client";

import Link from "next/link";
import { useId, useState, useTransition, type FormEvent } from "react";
import { useRouter } from "next/navigation";
import type { PartnerChoice, PartnerOption } from "@/lib/partner-choice";
import { PartnerCombobox } from "@/components/partner-combobox";
import { deleteRegistration, saveRegistration } from "../actions";

export type RegistrationRow = {
  id: string; partner: { id: string; name: string }; registeredAt: string | null; deposit: number | null;
  journal: { id: string; number: number } | null;
};

const inputClass = "mt-1 w-full rounded-lg border border-slate-300 bg-white px-3 py-2 text-sm outline-none focus:border-emerald-600 focus:ring-2 focus:ring-emerald-100";
const money = new Intl.NumberFormat("de-DE", { style: "currency", currency: "EUR" });
const shortDay = new Intl.DateTimeFormat("de-DE", { dateStyle: "medium", timeZone: "UTC" });
const formatDay = (iso: string) => shortDay.format(new Date(iso + "T00:00:00Z"));
/** 10050 -> "100,50", 10000 -> "100" for editing. */
const formatInput = (cents: number) => (cents % 100 ? (cents / 100).toFixed(2).replace(".", ",") : String(cents / 100));
const today = () => new Date().toISOString().slice(0, 10);

/** Anmeldung form: a new one, or an existing one (fixed partner shown, changeable). */
function RegistrationForm({ projectId, registration, partners, suggestedDeposit, onDone, onCancel }: {
  projectId: string;
  registration: RegistrationRow | null;
  partners: PartnerOption[];
  suggestedDeposit: number | null;
  onDone: (message: string) => void;
  onCancel?: () => void;
}) {
  const prefix = useId();
  const [pending, startTransition] = useTransition();
  const [error, setError] = useState("");
  const [partner, setPartner] = useState<PartnerChoice>(registration ? { id: registration.partner.id } : null);
  const [date, setDate] = useState(registration?.registeredAt ?? today());
  const initialDeposit = registration ? registration.deposit : suggestedDeposit;
  const [deposit, setDeposit] = useState(initialDeposit ? formatInput(initialDeposit) : "");

  function submit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    if (pending) return;
    if (!partner) {
      setError("Bitte wähle einen Partner.");
      return;
    }
    setError("");
    startTransition(async () => {
      try {
        const result = await saveRegistration(projectId, registration?.id ?? null, { partner, date, deposit });
        if (result.error) {
          setError(result.error);
          return;
        }
        if (!registration) {
          setPartner(null);
          setDate(today());
        }
        onDone(registration ? "Anmeldung gespeichert." : "Anmeldung eingetragen.");
      } catch {
        setError("Speichern nicht möglich. Bitte lade die Seite neu und versuche es erneut.");
      }
    });
  }

  return (
    <form onSubmit={submit} aria-busy={pending} aria-label={registration ? `Anmeldung ${registration.partner.name} bearbeiten` : "Neue Anmeldung"}>
      <fieldset disabled={pending} className="grid items-end gap-3 disabled:opacity-60 sm:grid-cols-[minmax(0,2fr)_minmax(0,1fr)_minmax(0,1fr)_auto]">
        <div>
          <span className="text-sm font-medium">Partner</span>
          <div className="mt-1"><PartnerCombobox label="Partner" partners={partners} value={partner} onChange={setPartner} /></div>
        </div>
        <div>
          <label htmlFor={prefix + "-date"} className="text-sm font-medium">Anmeldedatum</label>
          <input id={prefix + "-date"} type="date" required value={date} onChange={(event) => setDate(event.target.value)} className={inputClass} />
        </div>
        <div>
          <label htmlFor={prefix + "-deposit"} className="text-sm font-medium">Anzahlung (€)</label>
          <input id={prefix + "-deposit"} inputMode="decimal" value={deposit} onChange={(event) => setDeposit(event.target.value)} placeholder="keine"
            className={`${inputClass} text-right tabular-nums`} aria-describedby={prefix + "-hint"} />
        </div>
        <div className="flex gap-2">
          <button type="submit" className="rounded-lg bg-emerald-700 px-4 py-2 text-sm font-semibold text-white hover:bg-emerald-800">
            {pending ? "Wird gespeichert…" : registration ? "Speichern" : "Anmelden"}
          </button>
          {onCancel && <button type="button" onClick={onCancel} className="rounded-lg border border-slate-300 px-3 py-2 text-sm hover:bg-slate-50">Abbrechen</button>}
        </div>
      </fieldset>
      <p id={prefix + "-hint"} className="mt-2 text-xs text-slate-500">
        {!registration && suggestedDeposit ? `Vorschlag aus den bisherigen Anmeldungen: ${money.format(suggestedDeposit / 100)}. ` : ""}
        Mit Anzahlung wird ein Buchungssatz angelegt: Forderungen gegenüber Personen und Unternehmen an Erhaltene Anzahlungen, mit Partner und Projekt.
      </p>
      {error && <p role="alert" className="mt-2 text-sm text-red-700">{error}</p>}
    </form>
  );
}

function RegistrationItem({ registration, projectId, partners, editing, onEdit, onDone }: {
  registration: RegistrationRow; projectId: string; partners: PartnerOption[];
  editing: boolean; onEdit: (open: boolean) => void; onDone: (message: string) => void;
}) {
  const [pending, startTransition] = useTransition();
  const [error, setError] = useState("");
  function remove() {
    const question = registration.journal
      ? `Anmeldung von ${registration.partner.name} löschen? Der Buchungssatz der Anzahlung wird ebenfalls gelöscht.`
      : `Anmeldung von ${registration.partner.name} löschen?`;
    if (!window.confirm(question)) return;
    setError("");
    startTransition(async () => {
      try {
        const result = await deleteRegistration(registration.id);
        if (result.error) setError(result.error);
        else onDone("Anmeldung gelöscht.");
      } catch {
        setError("Löschen nicht möglich. Bitte lade die Seite neu und versuche es erneut.");
      }
    });
  }
  if (editing) {
    return <li className="border-t border-slate-100 bg-emerald-50/40 px-5 py-4">
      <RegistrationForm projectId={projectId} registration={registration} partners={partners} suggestedDeposit={null}
        onDone={(message) => { onEdit(false); onDone(message); }} onCancel={() => onEdit(false)} />
    </li>;
  }
  return (
    <li className="flex flex-wrap items-center gap-x-6 gap-y-1 border-t border-slate-100 px-5 py-3 text-sm">
      <Link href={`/partners/${registration.partner.id}?project=${projectId}`} className="min-w-40 flex-1 font-medium hover:text-emerald-700 hover:underline">{registration.partner.name}</Link>
      <span className="w-32 text-slate-600">{registration.registeredAt ? formatDay(registration.registeredAt) : <span className="text-slate-400" title="Teilnehmer ohne Anmeldedatum">nicht angemeldet</span>}</span>
      <span className="w-28 text-right tabular-nums">{registration.deposit ? money.format(registration.deposit / 100) : <span className="text-slate-400">keine Anzahlung</span>}</span>
      <span className="w-40">
        {registration.journal
          ? <Link href={`/journal/${registration.journal.id}`} className="text-emerald-700 hover:underline">Buchungssatz Nr. {registration.journal.number}</Link>
          : registration.deposit ? <span className="text-amber-700" title="Speichere die Anmeldung erneut, um ihn neu anzulegen">Buchungssatz fehlt</span> : null}
      </span>
      <span className="ml-auto flex gap-3">
        <button onClick={() => onEdit(true)} disabled={pending} className="font-semibold text-emerald-700 hover:underline disabled:opacity-50"
          aria-label={`Anmeldung ${registration.partner.name} bearbeiten`}>{registration.registeredAt ? "Bearbeiten" : "Anmelden"}</button>
        <button onClick={remove} disabled={pending} className="text-red-700 hover:underline disabled:opacity-50"
          aria-label={`Anmeldung ${registration.partner.name} löschen`}>{pending ? "Wird gelöscht…" : "Löschen"}</button>
      </span>
      {error && <p role="alert" className="w-full text-right text-xs text-red-700">{error}</p>}
    </li>
  );
}

/**
 * Anmeldungen of a project: who registered when and with which Anzahlung.
 * The Anzahlung of a new one is suggested from the earlier ones.
 */
export function Registrations({ projectId, registrations, partners, suggestedDeposit }: {
  projectId: string; registrations: RegistrationRow[]; partners: PartnerOption[]; suggestedDeposit: number | null;
}) {
  const router = useRouter();
  const [editing, setEditing] = useState<string | null>(null);
  const [notice, setNotice] = useState("");
  const done = (message: string) => {
    setNotice(message);
    router.refresh();
  };
  const registered = registrations.filter((item) => item.registeredAt);
  const deposits = registered.reduce((sum, item) => sum + (item.deposit ?? 0), 0);
  return (
    <section className="mt-6 rounded-xl border border-slate-200 bg-white shadow-sm" aria-labelledby="registrations-heading">
      <div className="px-5 pt-5">
        <h2 id="registrations-heading" className="text-lg font-semibold">Anmeldungen</h2>
        <p className="mt-1 text-sm text-slate-600">
          {registered.length} {registered.length === 1 ? "Anmeldung" : "Anmeldungen"}{deposits > 0 && <> · Anzahlungen gesamt {money.format(deposits / 100)}</>}.
          Angemeldete sind Teilnehmer des Projekts und beim Aufteilen vorausgewählt.
        </p>
      </div>
      <div className="px-5 py-4">
        <RegistrationForm key={`new-${suggestedDeposit ?? ""}-${registrations.length}`} projectId={projectId} registration={null} partners={partners}
          suggestedDeposit={suggestedDeposit} onDone={done} />
        {notice && <p role="status" className="mt-2 text-sm text-emerald-700">{notice}</p>}
      </div>
      {registrations.length > 0 && <ul aria-label="Anmeldungen">
        {registrations.map((registration) => <RegistrationItem key={registration.id} registration={registration} projectId={projectId} partners={partners}
          editing={editing === registration.id} onEdit={(open) => setEditing(open ? registration.id : null)} onDone={done} />)}
      </ul>}
    </section>
  );
}
