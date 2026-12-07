"use client";

import { useId, useState, useTransition, type FormEvent } from "react";
import { useRouter } from "next/navigation";
import { createCheckpoint, deleteCheckpoint, updateCheckpoint } from "./actions";

const inputClass = "mt-1 w-full rounded-lg border border-slate-300 bg-white px-3 py-2 text-sm outline-none focus:border-emerald-600 focus:ring-2 focus:ring-emerald-100";
const buttonClass = "rounded-lg bg-emerald-700 px-4 py-2.5 text-sm font-semibold text-white hover:bg-emerald-800 disabled:opacity-50";

function today() {
  const now = new Date();
  return `${now.getFullYear()}-${String(now.getMonth() + 1).padStart(2, "0")}-${String(now.getDate()).padStart(2, "0")}`;
}

type Checkpoint = { id: string; date: string; balance: string; note: string | null };

function CheckpointFields({ checkpoint, currency }: { checkpoint?: Checkpoint; currency: string }) {
  const prefix = useId();
  return (
    <div className="grid gap-4 sm:grid-cols-3">
      <div><label htmlFor={prefix + "-date"} className="text-sm font-medium">Stichtag *</label>
        <input id={prefix + "-date"} name="date" type="date" required defaultValue={checkpoint?.date ?? today()} className={inputClass} aria-describedby={prefix + "-date-hint"} />
        <p id={prefix + "-date-hint"} className="mt-1 text-xs text-slate-500">Tagesendsaldo: inkl. aller Buchungen dieses Tages.</p></div>
      <div><label htmlFor={prefix + "-balance"} className="text-sm font-medium">Saldo ({currency}) *</label>
        <input id={prefix + "-balance"} name="balance" required inputMode="decimal" placeholder="115,00" defaultValue={checkpoint ? checkpoint.balance.replace(".", ",") : ""} className={inputClass} /></div>
      <div><label htmlFor={prefix + "-note"} className="text-sm font-medium">Notiz</label>
        <input id={prefix + "-note"} name="note" maxLength={1000} placeholder="z. B. Kasse gezählt" defaultValue={checkpoint?.note ?? ""} className={inputClass} /></div>
    </div>
  );
}

/** "Saldo erfassen" on the transaction list: a toggle button that opens the form. */
export function NewCheckpoint({ bucketId, currency }: { bucketId: string; currency: string }) {
  const router = useRouter();
  const [open, setOpen] = useState(false);
  const [pending, startTransition] = useTransition();
  const [error, setError] = useState("");

  function submit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    if (pending) return;
    const data = new FormData(event.currentTarget);
    data.set("bucketId", bucketId);
    setError("");
    startTransition(async () => {
      try {
        const result = await createCheckpoint(data);
        if (result.error) setError(result.error);
        else { setOpen(false); router.refresh(); }
      } catch {
        setError("Speichern nicht möglich. Bitte lade die Seite neu und versuche es erneut.");
      }
    });
  }

  if (!open) return <button type="button" onClick={() => setOpen(true)} className={buttonClass}>Saldo erfassen</button>;
  return (
    <section className="mt-6 w-full rounded-xl border border-emerald-200 bg-white p-6 shadow-sm" aria-label="Saldo erfassen">
      <h2 className="text-lg font-semibold">Saldo erfassen</h2>
      <p className="mt-1 text-sm text-slate-600">Die Differenz zum erwarteten Kontostand wird automatisch als Buchung angelegt und bei späteren Änderungen neu berechnet. Der erste Saldo eines Buckets ergibt den Anfangsbestand.</p>
      <form onSubmit={submit} className="mt-4" aria-busy={pending}>
        <fieldset disabled={pending} className="space-y-4 disabled:opacity-60">
          <CheckpointFields currency={currency} />
          <div className="flex gap-3"><button type="submit" className={buttonClass}>{pending ? "Wird gespeichert…" : "Speichern"}</button><button type="button" onClick={() => setOpen(false)} className="rounded-lg border border-slate-300 px-4 py-2.5 text-sm hover:bg-slate-50">Abbrechen</button></div>
        </fieldset>
        {error && <p role="alert" className="mt-4 text-sm text-red-700">{error}</p>}
      </form>
    </section>
  );
}

/** Edit/delete form on the detail page of a checkpoint's adjustment booking. */
export function EditCheckpoint({ checkpoint, currency, backHref }: { checkpoint: Checkpoint; currency: string; backHref: string }) {
  const router = useRouter();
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
    run(() => updateCheckpoint(checkpoint.id, data), () => { setNotice("Saldo gespeichert, Differenz neu berechnet."); router.refresh(); });
  }
  function remove() {
    if (pending || !window.confirm("Saldo löschen? Die zugehörige Differenzbuchung wird ebenfalls gelöscht und der nächste Saldo neu berechnet.")) return;
    run(() => deleteCheckpoint(checkpoint.id), () => router.push(backHref));
  }

  return (
    <form onSubmit={submit} aria-busy={pending}>
      <fieldset disabled={pending} className="space-y-4 disabled:opacity-60">
        <CheckpointFields checkpoint={checkpoint} currency={currency} />
        <div className="flex flex-wrap gap-3">
          <button type="submit" className={buttonClass}>{pending ? "Wird gespeichert…" : "Saldo speichern"}</button>
          <button type="button" onClick={remove} className="rounded-lg border border-red-200 px-4 py-2.5 text-sm text-red-700 hover:bg-red-50">Saldo löschen</button>
        </div>
      </fieldset>
      {notice && <p role="status" className="mt-4 text-sm text-emerald-700">{notice}</p>}
      {error && <p role="alert" className="mt-4 text-sm text-red-700">{error}</p>}
    </form>
  );
}
