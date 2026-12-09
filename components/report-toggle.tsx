import type { ReactNode } from "react";

/** Expand/collapse button for rows and columns of the report tables. */
export function Toggle({ open, onClick, label, children }: { open: boolean; onClick: () => void; label: string; children: ReactNode }) {
  return <button type="button" onClick={onClick} aria-expanded={open} aria-label={`${label} ${open ? "zuklappen" : "aufklappen"}`}
    className="inline-flex items-center gap-1 rounded px-1 hover:bg-slate-200 focus-visible:outline-2 focus-visible:outline-emerald-700">
    <span aria-hidden="true" className="inline-block w-3 text-slate-500">{open ? "▾" : "▸"}</span>{children}
  </button>;
}
