/** Column filters of the transaction list. Shared by the server page and the client filter row; values live in the URL. */

export const BOOKING_STATUSES = ["none", "open", "booked"] as const;
export type BookingStatus = (typeof BOOKING_STATUSES)[number];
export const BOOKING_STATUS_LABELS: Record<BookingStatus, string> = { none: "Nicht gebucht", open: "Offen", booked: "Gebucht" };

export const PAGE_SIZES = [50, 100, 250, 500] as const;
export const DEFAULT_PAGE_SIZE = 100;

export type TransactionFilters = {
  /** YYYY-MM-DD, inclusive. */
  from: string;
  to: string;
  partner: string;
  q: string;
  /** Raw input, German ("-12,50") or dot notation. */
  min: string;
  max: string;
  status: BookingStatus[];
};

export const EMPTY_FILTERS: TransactionFilters = { from: "", to: "", partner: "", q: "", min: "", max: "", status: [] };

type RawParams = Record<string, string | string[] | undefined>;
const text = (value: string | string[] | undefined) => (typeof value === "string" ? value : "").slice(0, 200);

export function isDay(value: string) {
  if (!/^\d{4}-\d{2}-\d{2}$/.test(value)) return false;
  const date = new Date(value + "T00:00:00Z");
  return !Number.isNaN(date.getTime()) && date.toISOString().startsWith(value);
}

/** "1.234,56" / "-12,5" / "12.50" -> "1234.56" / "-12.5" / "12.50"; null if not a valid amount. */
export function parseFilterAmount(raw: string): string | null {
  let value = raw.replace(/[\s€]/g, "");
  if (!value) return null;
  if (value.includes(",")) value = value.replace(/\./g, "").replace(",", ".");
  return /^[+-]?\d+(\.\d{1,2})?$/.test(value) ? value.replace(/^\+/, "") : null;
}

export function readTransactionFilters(params: RawParams): TransactionFilters {
  const from = text(params.from), to = text(params.to);
  const status = text(params.status).split(",").filter((value): value is BookingStatus => (BOOKING_STATUSES as readonly string[]).includes(value));
  return {
    from: isDay(from) ? from : "", to: isDay(to) ? to : "",
    partner: text(params.partner).trim(), q: text(params.q).trim(),
    min: text(params.min).trim(), max: text(params.max).trim(),
    status: BOOKING_STATUSES.filter((value) => status.includes(value)),
  };
}

export function readPageSize(raw: string | string[] | undefined) {
  const size = Number(typeof raw === "string" ? raw : "");
  return (PAGE_SIZES as readonly number[]).includes(size) ? size : DEFAULT_PAGE_SIZE;
}

export function hasActiveFilters(filters: TransactionFilters) {
  return Boolean(filters.from || filters.to || filters.partner || filters.q
    || parseFilterAmount(filters.min) || parseFilterAmount(filters.max) || filters.status.length);
}

/** Builds /transactions?bucket=…&filters…&size=…&page=… with defaults left out, so URLs stay short and shareable. */
export function transactionsHref(bucket: string, filters: TransactionFilters, size: number, page = 1) {
  const query = new URLSearchParams({ bucket });
  if (filters.from) query.set("from", filters.from);
  if (filters.to) query.set("to", filters.to);
  if (filters.partner.trim()) query.set("partner", filters.partner.trim());
  if (filters.q.trim()) query.set("q", filters.q.trim());
  if (filters.min.trim()) query.set("min", filters.min.trim());
  if (filters.max.trim()) query.set("max", filters.max.trim());
  if (filters.status.length) query.set("status", filters.status.join(","));
  if (size !== DEFAULT_PAGE_SIZE) query.set("size", String(size));
  if (page > 1) query.set("page", String(page));
  return `/transactions?${query}`;
}
