"use client";

import Link from "next/link";
import { useState, useTransition } from "react";
import { useRouter } from "next/navigation";
import { bookTransaction } from "../journal/actions";

export type JournalState = { id: string; balanced: boolean } | null;

/** "Buchen" for an unbooked transaction, otherwise a link to its journal with its status. */
export function BookButton({ transactionId, journal, size = "small" }: { transactionId: string; journal: JournalState; size?: "small" | "large" }) {
  const router = useRouter();
  const [pending, startTransition] = useTransition();
  const [error, setError] = useState("");
  const padding = size === "small" ? "px-2.5 py-1 text-xs" : "px-4 py-2.5 text-sm";

  if (journal) {
    return <Link href={`/journal/${journal.id}`} className={`inline-block whitespace-nowrap rounded-lg font-medium ${padding} ${journal.balanced
      ? "text-emerald-800 hover:bg-emerald-100" : "bg-amber-100 text-amber-900 hover:bg-amber-200"}`}>
      {journal.balanced ? "✓ Gebucht" : "Offen"}
    </Link>;
  }
  function book() {
    setError("");
    startTransition(async () => {
      try {
        const result = await bookTransaction(transactionId);
        if (result.error) setError(result.error);
        else router.push(`/journal/${result.id}`);
      } catch {
        setError("Buchen nicht möglich. Bitte lade die Seite neu.");
      }
    });
  }
  return <>
    <button type="button" onClick={book} disabled={pending} className={`whitespace-nowrap rounded-lg border border-emerald-700 font-semibold text-emerald-800 hover:bg-emerald-700 hover:text-white disabled:opacity-50 ${padding}`}>
      {pending ? "…" : "Buchen"}
    </button>
    {error && <span role="alert" className="mt-1 block text-xs text-red-700">{error}</span>}
  </>;
}
