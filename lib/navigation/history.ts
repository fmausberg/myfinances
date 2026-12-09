/** Pages the user visited, newest first, kept in the browser (localStorage) per user. */
export type HistoryEntry = { key: string; href: string; title: string; at: number };

export const HISTORY_SIZE = 10;
const APP_TITLE = "My Finances";

/**
 * URL parameters that make a page a different place. All other parameters are filters
 * (period, page, project …): changing them updates the entry instead of adding one.
 */
const IDENTITY_PARAMS: Record<string, string[]> = {
  "/transactions": ["bucket"],
  "/report-lines": ["report", "account", "types", "partner"],
};

export function historyKey(pathname: string, search: URLSearchParams) {
  const names = IDENTITY_PARAMS[pathname] ?? [];
  const identity = names.flatMap((name) => (search.has(name) ? [`${name}=${search.get(name)}`] : []));
  return identity.length ? `${pathname}?${identity.join("&")}` : pathname;
}

/** Document title without the app suffix ("Transaktion #12 | My Finances" → "Transaktion #12"). */
export function historyTitle(documentTitle: string, pathname: string) {
  const title = documentTitle.replace(/\s*\|\s*My Finances$/, "").trim();
  if (!title || title === APP_TITLE) return pathname === "/" ? "Mein Konto" : pathname;
  return title;
}

/** Moves the visited page to the top: every page appears once, at most HISTORY_SIZE entries. */
export function recordVisit(entries: HistoryEntry[], visit: HistoryEntry) {
  return [visit, ...entries.filter((entry) => entry.key !== visit.key)].slice(0, HISTORY_SIZE);
}

/** Sets the title of an entry, e.g. once the page's metadata arrived after the navigation. */
export function retitle(entries: HistoryEntry[], key: string, title: string) {
  return entries.map((entry) => (entry.key === key ? { ...entry, title } : entry));
}

export function parseHistory(raw: string | null): HistoryEntry[] {
  try {
    const value: unknown = raw ? JSON.parse(raw) : [];
    if (!Array.isArray(value)) return [];
    return value.filter((entry): entry is HistoryEntry =>
      !!entry && typeof entry.key === "string" && typeof entry.href === "string" && entry.href.startsWith("/")
      && typeof entry.title === "string" && typeof entry.at === "number").slice(0, HISTORY_SIZE);
  } catch {
    return [];
  }
}
