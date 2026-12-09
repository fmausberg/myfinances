"use client";

import { useId, useState, useTransition } from "react";
import { useRouter } from "next/navigation";
import { PartnerCombobox } from "@/components/partner-combobox";
import type { PartnerChoice, PartnerOption } from "@/lib/partner-choice";
import { assignTransactionPartner } from "./actions";

/** Assigns the partner of a transaction; saves as soon as a partner is chosen or removed. */
export function PartnerAssignment({ transactionId, partnerId, partners }: { transactionId: string; partnerId: string | null; partners: PartnerOption[] }) {
  const router = useRouter();
  const id = useId();
  const [value, setValue] = useState<PartnerChoice>(partnerId ? { id: partnerId } : null);
  const [error, setError] = useState("");
  const [pending, startTransition] = useTransition();

  function change(next: PartnerChoice) {
    const previous = value;
    setValue(next);
    setError("");
    startTransition(async () => {
      try {
        const result = await assignTransactionPartner(transactionId, next);
        if (result.error) {
          setValue(previous);
          setError(result.error);
        } else router.refresh();
      } catch {
        setValue(previous);
        setError("Der Partner konnte nicht zugeordnet werden. Bitte lade die Seite neu und versuche es erneut.");
      }
    });
  }

  return (
    <div className="flex flex-wrap items-center gap-3">
      <label htmlFor={id} className="text-sm text-slate-600">Partner:</label>
      <fieldset disabled={pending} aria-busy={pending} className="w-72 disabled:opacity-60">
        <PartnerCombobox id={id} label="Partner" partners={partners} value={value} onChange={change} placeholder="Partner zuordnen…" />
      </fieldset>
      {pending && <span role="status" className="text-xs text-slate-500">Wird gespeichert…</span>}
      {error && <p role="alert" className="text-sm text-red-700">{error}</p>}
    </div>
  );
}
