"use client";

import { useState, useTransition } from "react";
import { useRouter } from "next/navigation";
import { deleteImport } from "../actions";

/** importedCount null = import not executed yet (discard), number = undo a completed import. */
export function DeleteImportButton({ importId, importedCount, mergedCount = 0 }: { importId: string; importedCount: number | null; mergedCount?: number }) {
  const router = useRouter();
  const [pending, startTransition] = useTransition();
  const [error, setError] = useState("");
  const label = importedCount === null ? "Import verwerfen" : "Import rückgängig machen";

  function remove() {
    const question = importedCount === null
      ? "Hochgeladene Datei verwerfen?"
      : `Import rückgängig machen? Die ${importedCount} mit diesem Import angelegten Buchungen werden unwiderruflich gelöscht.`
        + (mergedCount ? ` ${mergedCount} abgeglichene ${mergedCount === 1 ? "Buchung wird wieder zur manuellen Buchung" : "Buchungen werden wieder zu manuellen Buchungen"} (mit ihrem Buchungssatz).` : "");
    if (pending || !window.confirm(question)) return;
    setError("");
    startTransition(async () => {
      try {
        const result = await deleteImport(importId);
        if (result.error) setError(result.error);
        else router.push("/imports");
      } catch {
        setError("Löschen nicht möglich. Bitte versuche es erneut.");
      }
    });
  }

  return (
    <div className="text-right">
      <button type="button" onClick={remove} disabled={pending} className="rounded-lg border border-red-200 px-4 py-2.5 text-sm text-red-700 hover:bg-red-50 disabled:opacity-50">{pending ? "Wird gelöscht…" : label}</button>
      {error && <p role="alert" className="mt-2 text-sm text-red-700">{error}</p>}
    </div>
  );
}
