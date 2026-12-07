"use client";

import { useId, useState, useTransition, type FormEvent } from "react";
import { useRouter } from "next/navigation";
import { MAX_FILE_BYTES } from "@/lib/csv-import";
import { uploadImport } from "./actions";

const inputClass = "mt-2 w-full rounded-lg border border-slate-300 bg-white px-3 py-2.5 outline-none focus:border-emerald-600 focus:ring-2 focus:ring-emerald-100";

export function UploadForm({ buckets, defaultBucketId }: {
  buckets: { id: string; name: string; currency: string }[];
  defaultBucketId: string;
}) {
  const prefix = useId();
  const router = useRouter();
  const [pending, startTransition] = useTransition();
  const [error, setError] = useState("");

  function submit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    if (pending) return;
    const data = new FormData(event.currentTarget);
    const file = data.get("file");
    if (file instanceof File && file.size > MAX_FILE_BYTES) {
      setError("Die Datei ist größer als 5 MB.");
      return;
    }
    setError("");
    startTransition(async () => {
      try {
        const result = await uploadImport(data);
        if (result.error) setError(result.error);
        else router.push(`/imports/${result.id}`);
      } catch {
        setError("Hochladen nicht möglich. Bitte lade die Seite neu und versuche es erneut.");
      }
    });
  }

  return (
    <section className="mt-8 rounded-xl border border-emerald-200 bg-white p-6 shadow-sm" aria-labelledby={prefix + "-heading"}>
      <h2 id={prefix + "-heading"} className="text-lg font-semibold">1. Datei hochladen</h2>
      <form onSubmit={submit} className="mt-5" aria-busy={pending}>
        <fieldset disabled={pending} className="grid gap-5 disabled:opacity-60 sm:grid-cols-2">
          <div>
            <label htmlFor={prefix + "-bucket"} className="text-sm font-medium">Ziel-Bucket *</label>
            <select id={prefix + "-bucket"} name="bucketId" required defaultValue={defaultBucketId} className={inputClass}>
              <option value="">Bitte auswählen</option>
              {buckets.map((bucket) => <option key={bucket.id} value={bucket.id}>{bucket.name} ({bucket.currency})</option>)}
            </select>
          </div>
          <div>
            <label htmlFor={prefix + "-file"} className="text-sm font-medium">CSV-Datei *</label>
            <input id={prefix + "-file"} name="file" type="file" required accept=".csv,.txt,text/csv,text/plain" className={inputClass + " file:mr-3 file:rounded file:border-0 file:bg-emerald-50 file:px-3 file:py-1 file:text-emerald-800"} aria-describedby={prefix + "-file-help"} />
            <p id={prefix + "-file-help"} className="mt-1 text-xs text-slate-500">Max. 5 MB. Trennzeichen, Zeichensatz und Kopfzeile werden automatisch erkannt.</p>
          </div>
          <div className="sm:col-span-2"><button type="submit" className="rounded-lg bg-emerald-700 px-4 py-2.5 text-sm font-semibold text-white hover:bg-emerald-800 disabled:opacity-50">{pending ? "Wird hochgeladen…" : "Hochladen und weiter zur Zuordnung"}</button></div>
        </fieldset>
        {error && <p role="alert" className="mt-4 text-sm text-red-700">{error}</p>}
      </form>
    </section>
  );
}
