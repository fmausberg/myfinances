"use client";

import { useId, useRef, useState, useTransition, type FormEvent, type Ref } from "react";
import { useRouter } from "next/navigation";
import { PartnerCombobox } from "@/components/partner-combobox";
import type { PartnerChoice, PartnerOption } from "@/lib/partner-choice";
import { createTransaction, deleteTransaction, updateTransaction } from "./actions";

const inputClass = "mt-1 w-full rounded-lg border border-slate-300 bg-white px-3 py-2 text-sm outline-none focus:border-emerald-600 focus:ring-2 focus:ring-emerald-100";
const buttonClass = "rounded-lg bg-emerald-700 px-4 py-2.5 text-sm font-semibold text-white hover:bg-emerald-800 disabled:opacity-50";
const secondaryClass = "rounded-lg border border-slate-300 px-4 py-2.5 text-sm hover:bg-slate-50";

function today() {
  const now = new Date();
  return `${now.getFullYear()}-${String(now.getMonth() + 1).padStart(2, "0")}-${String(now.getDate()).padStart(2, "0")}`;
}

export type ManualTransaction = {
  id: string;
  /** YYYY-MM-DD */
  date: string;
  /** Signed amount with dot as decimal separator, e.g. "-12.50". */
  amount: string;
  counterpartyName: string | null;
  counterpartyId: string | null;
  description: string | null;
  reference: string | null;
};

function TransactionFields({ transaction, currency, partners, partner, onPartnerChange, amountRef }: {
  transaction?: ManualTransaction; currency: string; partners: PartnerOption[];
  partner: PartnerChoice; onPartnerChange: (partner: PartnerChoice) => void; amountRef?: Ref<HTMLInputElement>;
}) {
  const prefix = useId();
  const incoming = transaction ? !transaction.amount.startsWith("-") : false;
  const amount = transaction ? transaction.amount.replace(/^-/, "").replace(".", ",") : "";
  const radio = "peer sr-only";
  const pill = "block cursor-pointer px-4 py-2 text-sm peer-checked:font-semibold peer-focus-visible:ring-2 peer-focus-visible:ring-emerald-300";
  return (
    <div className="space-y-4">
      <fieldset>
        <legend className="text-sm font-medium">Art *</legend>
        <div className="mt-1 inline-flex overflow-hidden rounded-lg border border-slate-300 bg-white">
          <label><input type="radio" name="direction" value="out" defaultChecked={!incoming} className={radio} />
            <span className={`${pill} peer-checked:bg-red-50 peer-checked:text-red-700`}>− Ausgabe</span></label>
          <label className="border-l border-slate-300"><input type="radio" name="direction" value="in" defaultChecked={incoming} className={radio} />
            <span className={`${pill} peer-checked:bg-emerald-50 peer-checked:text-emerald-700`}>+ Einnahme</span></label>
        </div>
      </fieldset>
      <div className="grid gap-4 sm:grid-cols-3">
        <div><label htmlFor={prefix + "-amount"} className="text-sm font-medium">Betrag ({currency}) *</label>
          <input id={prefix + "-amount"} ref={amountRef} name="amount" required inputMode="decimal" placeholder="12,50" autoComplete="off" defaultValue={amount} className={inputClass} /></div>
        <div><label htmlFor={prefix + "-date"} className="text-sm font-medium">Datum *</label>
          <input id={prefix + "-date"} name="date" type="date" required defaultValue={transaction?.date ?? today()} className={inputClass} /></div>
        <div><label htmlFor={prefix + "-partner"} className="text-sm font-medium">Partner</label>
          <div className="mt-1"><PartnerCombobox id={prefix + "-partner"} label="Partner" partners={partners} value={partner} onChange={onPartnerChange} placeholder="z. B. Bäckerei" /></div>
          <input type="hidden" name="partner" value={JSON.stringify(partner)} />
          {/* Bookings from before the partner picker may carry a free-text name without a partner. */}
          {partner === null && transaction?.counterpartyName && !transaction.counterpartyId
            && <p className="mt-1 text-xs text-slate-500">Bisher ohne Partner: „{transaction.counterpartyName}“</p>}</div>
      </div>
      <div className="grid gap-4 sm:grid-cols-3">
        <div className="sm:col-span-2"><label htmlFor={prefix + "-description"} className="text-sm font-medium">Verwendungszweck</label>
          <input id={prefix + "-description"} name="description" maxLength={1000} autoComplete="off" placeholder="z. B. Brötchen fürs Büro" defaultValue={transaction?.description ?? ""} className={inputClass} /></div>
        <div><label htmlFor={prefix + "-reference"} className="text-sm font-medium">Referenz / Belegnr.</label>
          <input id={prefix + "-reference"} name="reference" maxLength={200} autoComplete="off" defaultValue={transaction?.reference ?? ""} className={inputClass} /></div>
      </div>
    </div>
  );
}

/** "Buchung erfassen" on the transaction list: a toggle button that opens the form. */
export function NewTransaction({ bucketId, currency, partners, disabled }: { bucketId: string; currency: string; partners: PartnerOption[]; disabled?: boolean }) {
  const router = useRouter();
  const [open, setOpen] = useState(false);
  const [partner, setPartner] = useState<PartnerChoice>(null);
  const [pending, startTransition] = useTransition();
  const [error, setError] = useState("");
  const [notice, setNotice] = useState("");
  const amountRef = useRef<HTMLInputElement>(null);

  function submit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    if (pending) return;
    const form = event.currentTarget;
    // "Speichern & weitere" keeps the form open for the next receipt (e.g. a stack of cash receipts).
    const more = (event.nativeEvent as SubmitEvent).submitter?.getAttribute("value") === "more";
    const data = new FormData(form);
    data.set("bucketId", bucketId);
    setError("");
    setNotice("");
    startTransition(async () => {
      try {
        const result = await createTransaction(data);
        if (result.error) { setError(result.error); return; }
        router.refresh();
        setPartner(null);
        if (!more) { setOpen(false); return; }
        // Keep date and direction, clear the rest.
        for (const name of ["amount", "description", "reference"]) {
          const field = form.elements.namedItem(name);
          if (field instanceof HTMLInputElement) field.value = "";
        }
        setNotice("Buchung gespeichert. Du kannst die nächste erfassen.");
        amountRef.current?.focus();
      } catch {
        setError("Speichern nicht möglich. Bitte lade die Seite neu und versuche es erneut.");
      }
    });
  }

  if (!open) {
    return <button type="button" onClick={() => setOpen(true)} disabled={disabled} title={disabled ? "In archivierte Buckets kann nicht gebucht werden." : undefined} className={buttonClass}>Buchung erfassen</button>;
  }
  return (
    <section className="mt-6 w-full rounded-xl border border-emerald-200 bg-white p-6 shadow-sm" aria-label="Buchung erfassen">
      <h2 className="text-lg font-semibold">Buchung erfassen</h2>
      <p className="mt-1 text-sm text-slate-600">Manuelle Buchung, z. B. eine Barausgabe. Spätere Salden werden automatisch neu abgeglichen.</p>
      <form onSubmit={submit} className="mt-4" aria-busy={pending}>
        <fieldset disabled={pending} className="space-y-4 disabled:opacity-60">
          <TransactionFields currency={currency} partners={partners} partner={partner} onPartnerChange={setPartner} amountRef={amountRef} />
          <div className="flex flex-wrap gap-3">
            <button type="submit" value="close" className={buttonClass}>{pending ? "Wird gespeichert…" : "Speichern"}</button>
            <button type="submit" value="more" className={secondaryClass}>Speichern &amp; weitere</button>
            <button type="button" onClick={() => setOpen(false)} className={secondaryClass}>Schließen</button>
          </div>
        </fieldset>
        {notice && <p role="status" className="mt-4 text-sm text-emerald-700">{notice}</p>}
        {error && <p role="alert" className="mt-4 text-sm text-red-700">{error}</p>}
      </form>
    </section>
  );
}

/** Edit/delete form on the detail page of a manual booking. */
export function EditTransaction({ transaction, currency, partners, backHref }: { transaction: ManualTransaction; currency: string; partners: PartnerOption[]; backHref: string }) {
  const router = useRouter();
  const [partner, setPartner] = useState<PartnerChoice>(transaction.counterpartyId ? { id: transaction.counterpartyId } : null);
  const [pending, startTransition] = useTransition();
  const [error, setError] = useState("");
  const [notice, setNotice] = useState("");

  function run(action: () => Promise<{ error?: string }>, onSuccess: () => void) {
    setError("");
    setNotice("");
    startTransition(async () => {
      try {
        const result = await action();
        if (result.error) setError(result.error);
        else onSuccess();
      } catch {
        setError("Die Änderung ist fehlgeschlagen. Bitte versuche es erneut.");
      }
    });
  }
  function submit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    if (pending) return;
    const data = new FormData(event.currentTarget);
    run(() => updateTransaction(transaction.id, data), () => { setNotice("Buchung gespeichert."); router.refresh(); });
  }
  function remove() {
    if (pending || !window.confirm("Buchung löschen? Ein zugehöriger Buchungssatz wird mit gelöscht, spätere Salden werden neu abgeglichen.")) return;
    run(() => deleteTransaction(transaction.id), () => router.push(backHref));
  }

  return (
    <form onSubmit={submit} aria-busy={pending}>
      <fieldset disabled={pending} className="space-y-4 disabled:opacity-60">
        <TransactionFields transaction={transaction} currency={currency} partners={partners} partner={partner} onPartnerChange={setPartner} />
        <div className="flex flex-wrap gap-3">
          <button type="submit" className={buttonClass}>{pending ? "Wird gespeichert…" : "Buchung speichern"}</button>
          <button type="button" onClick={remove} className="rounded-lg border border-red-200 px-4 py-2.5 text-sm text-red-700 hover:bg-red-50">Buchung löschen</button>
        </div>
      </fieldset>
      {notice && <p role="status" className="mt-4 text-sm text-emerald-700">{notice}</p>}
      {error && <p role="alert" className="mt-4 text-sm text-red-700">{error}</p>}
    </form>
  );
}
