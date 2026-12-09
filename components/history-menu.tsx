"use client";

import Link from "next/link";
import { usePathname, useSearchParams } from "next/navigation";
import { useEffect, useRef, useState } from "react";
import { isNavigationItemActive, type NavigationData, type NavigationIconName } from "@/lib/navigation/model";
import { HISTORY_SIZE, historyKey, historyTitle, parseHistory, recordVisit, retitle, type HistoryEntry } from "@/lib/navigation/history";
import { NavigationIcon } from "./navigation-icon";

const relative = new Intl.RelativeTimeFormat("de-DE", { numeric: "auto" });

function ago(at: number, now: number) {
  const seconds = Math.round((at - now) / 1000);
  if (seconds > -60) return "gerade eben";
  const minutes = Math.round(seconds / 60);
  if (minutes > -60) return relative.format(minutes, "minute");
  const hours = Math.round(minutes / 60);
  if (hours > -24) return relative.format(hours, "hour");
  return relative.format(Math.round(hours / 24), "day");
}

/**
 * The last pages the user visited, behind a clock button in the header. Every navigation is
 * recorded in localStorage (per user); the title is the page's document title, which may arrive
 * after the navigation, so title changes update the current entry.
 */
export function HistoryMenu({ data }: { data: NavigationData }) {
  const pathname = usePathname();
  const searchParams = useSearchParams();
  const storageKey = `myfinances:history:${data.user.email}`;
  const [entries, setEntries] = useState<HistoryEntry[]>([]);
  const [open, setOpen] = useState(false);
  const [now, setNow] = useState(0);
  const root = useRef<HTMLDivElement>(null);
  const button = useRef<HTMLButtonElement>(null);
  const search = searchParams.toString();
  const currentKey = historyKey(pathname, new URLSearchParams(search));

  // Record the visit, then follow title changes of this page.
  useEffect(() => {
    const store = (update: (current: HistoryEntry[]) => HistoryEntry[]) => {
      const next = update(parseHistory(localStorage.getItem(storageKey)));
      localStorage.setItem(storageKey, JSON.stringify(next));
      setEntries(next);
    };
    const href = search ? `${pathname}?${search}` : pathname;
    store((current) => recordVisit(current, { key: currentKey, href, title: historyTitle(document.title, pathname), at: Date.now() }));
    const observer = new MutationObserver(() => {
      // The next page's title can arrive before this observer is disconnected: only rename while still here.
      if (historyKey(location.pathname, new URLSearchParams(location.search)) !== currentKey) return;
      store((current) => retitle(current, currentKey, historyTitle(document.title, pathname)));
    });
    observer.observe(document.head, { subtree: true, childList: true, characterData: true });
    return () => observer.disconnect();
  }, [storageKey, pathname, search, currentKey]);

  // Close on outside click and Escape (and on choosing an entry, below).
  useEffect(() => {
    if (!open) return;
    const onPointer = (event: PointerEvent) => { if (!root.current?.contains(event.target as Node)) setOpen(false); };
    const onKey = (event: KeyboardEvent) => { if (event.key === "Escape") { setOpen(false); button.current?.focus(); } };
    document.addEventListener("pointerdown", onPointer);
    document.addEventListener("keydown", onKey);
    return () => { document.removeEventListener("pointerdown", onPointer); document.removeEventListener("keydown", onKey); };
  }, [open]);

  const iconOf = (href: string): NavigationIconName | "history" => {
    const [path, query = ""] = href.split("?");
    if (path === "/report-lines") return new URLSearchParams(query).get("report") === "balance" ? "scale" : "chart";
    if (path.startsWith("/imports")) return "upload";
    return data.groups.flatMap((group) => group.items).find((item) => isNavigationItemActive(path, item.href))?.icon ?? "history";
  };

  const toggle = () => {
    if (!open) {
      setEntries(parseHistory(localStorage.getItem(storageKey))); // other tabs may have added visits
      setNow(Date.now());
    }
    setOpen(!open);
  };

  return (
    <div ref={root} className="relative ml-auto">
      <button ref={button} type="button" onClick={toggle} aria-expanded={open} aria-controls="history-menu" aria-label="Verlauf: zuletzt besuchte Seiten" title="Verlauf"
        className={`rounded-md p-2 hover:bg-slate-100 focus-visible:outline-emerald-700 ${open ? "bg-slate-100" : ""}`}>
        <NavigationIcon name="history" />
      </button>
      {open && <div id="history-menu" className="absolute right-0 top-full z-40 mt-2 w-96 max-w-[calc(100vw-2rem)] rounded-xl border border-slate-200 bg-white p-2 shadow-lg">
        <h2 className="px-2 pb-2 pt-1 text-xs font-medium text-slate-500">Zuletzt besucht</h2>
        {entries.length === 0
          ? <p className="px-2 py-3 text-sm text-slate-500">Noch kein Verlauf.</p>
          : <ol className="space-y-0.5">
            {entries.slice(0, HISTORY_SIZE).map((entry) => {
              const current = entry.key === currentKey;
              return <li key={entry.key}>
                <Link href={entry.href} onClick={() => setOpen(false)} aria-current={current ? "page" : undefined}
                  className={`flex items-center gap-3 rounded-lg px-2 py-2 text-sm focus-visible:outline-2 focus-visible:outline-emerald-700 ${current ? "bg-emerald-50 text-emerald-900" : "text-slate-700 hover:bg-slate-100"}`}>
                  <span className="text-slate-500"><NavigationIcon name={iconOf(entry.href)} /></span>
                  <span className="min-w-0 flex-1 truncate" title={entry.title}>{entry.title}</span>
                  <span className="shrink-0 text-xs text-slate-400">{current ? "aktuell" : ago(entry.at, now)}</span>
                </Link>
              </li>;
            })}
          </ol>}
      </div>}
    </div>
  );
}
