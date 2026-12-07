"use client";

import { useRouter } from "next/navigation";
import { useId, useTransition } from "react";

export function BucketFilter({ options, value }: { options: { value: string; label: string }[]; value: string }) {
  const id = useId();
  const router = useRouter();
  const [pending, startTransition] = useTransition();
  function change(bucket: string) {
    if (bucket) startTransition(() => router.push(`/transactions?${new URLSearchParams({ bucket })}`));
  }
  return (
    <div className="w-full sm:w-72">
      <label htmlFor={id} className="text-sm font-medium">Bucket</label>
      <select id={id} value={value} onChange={(event) => change(event.target.value)} aria-busy={pending}
        className="mt-1 w-full rounded-lg border border-slate-300 bg-white px-3 py-2.5 text-sm outline-none focus:border-emerald-600 focus:ring-2 focus:ring-emerald-100">
        {value === "" && <option value="" disabled>Bitte auswählen</option>}
        {options.map((option) => <option key={option.value} value={option.value}>{option.label}</option>)}
      </select>
    </div>
  );
}
