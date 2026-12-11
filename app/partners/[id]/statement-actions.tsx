"use client";

import { useState } from "react";

/** Copies the statement as plain text (e.g. for a chat message) or prints it (also to PDF). */
export function StatementActions({ message }: { message: string }) {
  const [copied, setCopied] = useState<"" | "ok" | "failed">("");
  async function copy() {
    try {
      await navigator.clipboard.writeText(message);
      setCopied("ok");
    } catch {
      setCopied("failed");
    }
  }
  return (
    <div className="mt-4 flex flex-wrap items-center gap-3 print:hidden">
      <button type="button" onClick={copy} className="rounded-lg bg-emerald-700 px-4 py-2 text-sm font-semibold text-white hover:bg-emerald-800">Als Text kopieren</button>
      <button type="button" onClick={() => window.print()} className="rounded-lg border border-slate-300 bg-white px-4 py-2 text-sm hover:bg-slate-50">Drucken / PDF</button>
      <span role="status" className="text-sm text-slate-600">
        {copied === "ok" ? "Kopiert – du kannst den Text jetzt z. B. in einen Chat einfügen." : copied === "failed" ? "Kopieren nicht möglich; bitte über „Drucken / PDF“ teilen." : ""}
      </span>
    </div>
  );
}
