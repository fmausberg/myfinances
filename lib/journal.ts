import type { BookingAccountType } from "@/generated/prisma/enums";
import { bookingAccountGroups } from "@/lib/booking-account-types";
import type { SplitMode } from "@/lib/split";

export type PostingAccountSource = {
  id: string;
  number: number;
  name: string;
  type: BookingAccountType;
  position: number;
  parentId: string | null;
  isPostable: boolean;
  isArchived: boolean;
  template: { isArchived: boolean; code: string } | null;
  bucket: { id: string } | null;
};

export const postingAccountSelect = {
  id: true, number: true, name: true, type: true, position: true, parentId: true, isPostable: true, isArchived: true,
  template: { select: { isArchived: true, code: true } },
  bucket: { select: { id: true } },
} as const;

export type PostingAccountOption = { id: string; label: string; type: BookingAccountType };

const typeOrder = bookingAccountGroups.flatMap((group) => group.types);

/**
 * Accounts a counter line may be booked on: active, postable leaf accounts that
 * are not the account of a bucket. Money moving between own buckets is booked
 * against an intermediate account (Geldtransit) from both sides, so each bucket
 * keeps its own transaction as the single source of its balance.
 * Labels carry the account path, e.g. "Lebensmittel › Supermarkt".
 */
export function postingAccountOptions(accounts: PostingAccountSource[]): PostingAccountOption[] {
  const byId = new Map(accounts.map((account) => [account.id, account]));
  const parents = new Set(accounts.map((account) => account.parentId).filter(Boolean));
  const options: (PostingAccountOption & { sort: string })[] = [];
  for (const account of accounts) {
    if (!account.isPostable || account.bucket || parents.has(account.id)) continue;
    const path: PostingAccountSource[] = [];
    const seen = new Set<string>();
    let current: PostingAccountSource | undefined = account;
    let active = true;
    while (current && !seen.has(current.id)) {
      seen.add(current.id);
      if (current.isArchived || current.template?.isArchived) active = false;
      path.unshift(current);
      current = current.parentId ? byId.get(current.parentId) : undefined;
    }
    if (!active || current) continue; // archived somewhere or a cycle
    options.push({
      id: account.id, type: account.type,
      label: path.map((item) => item.name).join(" › "),
      sort: path.map((item) => `${String(item.position).padStart(6, "0")}.${String(item.number).padStart(9, "0")}`).join("/"),
    });
  }
  return options
    .sort((a, b) => typeOrder.indexOf(a.type) - typeOrder.indexOf(b.type) || a.sort.localeCompare(b.sort))
    .map((option) => ({ id: option.id, label: option.label, type: option.type }));
}

/**
 * Accrual (abweichendes Leistungsdatum): which side of the balance sheet bridges
 * the time between service and payment. Keyed by money direction and by whether
 * the service lies before the payment.
 */
export type AccrualCase = "outBefore" | "outAfter" | "inBefore" | "inAfter";

export const accrualCases: Record<AccrualCase, { type: BookingAccountType; templateCode: string; label: string; hint: string }> = {
  outBefore: { type: "LIABILITIES", templateCode: "Offene Rechnungen", label: "Verbindlichkeit", hint: "Leistung vor Zahlung (Verbindlichkeit)" },
  outAfter: { type: "PREPAYMENTS", templateCode: "Geleistete Anzahlungen", label: "geleistete Anzahlung", hint: "Leistung nach Zahlung (geleistete Anzahlung)" },
  inBefore: { type: "RECEIVABLES", templateCode: "Ausstehende Einnahmen", label: "Forderung", hint: "Leistung vor Zahlung (Forderung)" },
  inAfter: { type: "LIABILITIES", templateCode: "Erhaltene Anzahlungen", label: "erhaltene Anzahlung", hint: "Leistung nach Zahlung (erhaltene Anzahlung)" },
};

/** Account types a clearing line may be booked on. */
export const accrualAccountTypes: BookingAccountType[] = ["RECEIVABLES", "PREPAYMENTS", "OTHER_CURRENT_ASSETS", "LIABILITIES"];

/** Days are compared as "YYYY-MM-DD" strings. */
export function accrualCase(outgoing: boolean, serviceDay: string, paymentDay: string): AccrualCase {
  const before = serviceDay < paymentDay;
  return outgoing ? (before ? "outBefore" : "outAfter") : (before ? "inBefore" : "inAfter");
}

/**
 * Default clearing account per case: the user's account created from the
 * matching standard template, otherwise an own account of that type and name
 * (templates added later are not copied to existing users). No suggestion
 * otherwise: the user picks one.
 */
export function accrualSuggestions(accounts: PostingAccountSource[], options: PostingAccountOption[]) {
  const postable = new Set(options.map((option) => option.id));
  const candidates = accounts.filter((account) => postable.has(account.id));
  return Object.fromEntries(Object.entries(accrualCases).map(([key, { type, templateCode }]) => {
    const match = candidates.find((account) => account.template?.code === templateCode)
      ?? candidates.find((account) => account.type === type && account.name.trim().toLowerCase() === templateCode.toLowerCase());
    return [key, match?.id ?? null];
  })) as Record<AccrualCase, string | null>;
}

/** -1250 -> "-12.50" */
export function fromCents(cents: number) {
  const abs = Math.abs(cents);
  return `${cents < 0 ? "-" : ""}${Math.floor(abs / 100)}.${String(abs % 100).padStart(2, "0")}`;
}

/** Sum of all line amounts in cents; 0 means Soll equals Haben. */
export function journalDifferenceCents(lines: { amount: { toFixed(digits: number): string } | string }[]) {
  return lines.reduce((sum, line) => sum + toCents(typeof line.amount === "string" ? line.amount : line.amount.toFixed(2)), 0);
}

/** A journal is booked once it has counter lines and Soll equals Haben. */
export function isJournalBalanced(lines: { amount: { toFixed(digits: number): string } | string; isTransactionLine: boolean }[]) {
  return lines.some((line) => !line.isTransactionLine) && journalDifferenceCents(lines) === 0;
}

/** "-12.50" -> -1250. Expects a normalized amount with dot separator. */
export function toCents(amount: string) {
  const negative = amount.startsWith("-");
  const [integer, decimals = ""] = amount.replace(/^[+-]/, "").split(".");
  const cents = Number(integer) * 100 + Number(decimals.padEnd(2, "0").slice(0, 2));
  return negative ? -cents : cents;
}

/** A calendar month, month 1-12. */
export type Month = { year: number; month: number };

/** At most this many months per evenly spread line. */
export const MAX_SPREAD_MONTHS = 60;

/** Reads "2027-01" (month input) as well as "01/2027" or "1.2027"; null when invalid. */
export function parseMonth(raw: string): Month | null {
  const value = raw.trim();
  const iso = /^(\d{4})-(\d{1,2})$/.exec(value);
  const local = /^(\d{1,2})[./](\d{4})$/.exec(value);
  const year = Number(iso ? iso[1] : local?.[2]);
  const month = Number(iso ? iso[2] : local?.[1]);
  if (!iso && !local) return null;
  return month >= 1 && month <= 12 && year >= 1900 && year <= 2999 ? { year, month } : null;
}

/** { year: 2027, month: 1 } -> "2027-01" */
export const formatMonth = ({ year, month }: Month) => `${year}-${String(month).padStart(2, "0")}`;

/** Number of months from `from` to `to`, both included; 0 or less when `to` lies before `from`. */
export const monthCount = (from: Month, to: Month) => (to.year - from.year) * 12 + to.month - from.month + 1;

/** Ultimo of a month as "YYYY-MM-DD". */
export const monthEnd = (year: number, month: number) => new Date(Date.UTC(year, month, 0)).toISOString().slice(0, 10);

/**
 * Gleichmäßig verteilen: equal monthly shares, each dated on the month's
 * ultimo. Leftover cents go to the first months, so 100 € over three months
 * become 33,34 + 33,33 + 33,33.
 */
export function spreadMonthly(cents: number, from: Month, to: Month): { day: string; cents: number }[] {
  const count = monthCount(from, to);
  const sign = cents < 0 ? -1 : 1;
  const base = Math.floor(Math.abs(cents) / count);
  const rest = Math.abs(cents) % count;
  return Array.from({ length: Math.max(count, 0) }, (_, index) => {
    const month = from.year * 12 + from.month - 1 + index;
    return { day: monthEnd(Math.floor(month / 12), (month % 12) + 1), cents: sign * (base + (index < rest ? 1 : 0)) };
  });
}

/** Leistungsdatum of a counter line: one day, an even monthly spread, or null for the payment day. */
export type LineService = { date: string } | { from: string; to: string } | null;

/** Aufteilung of an editor line as the editor works with it; partnerId null is the owner, values use a dot ("12.5"). */
export type EditorSplit = {
  mode: SplitMode; shareAccountId: string; seed: number;
  shares: { partnerId: string | null; value: string | null }[];
};

/** Saved split as read from the database, to rebuild its editor line. */
export type StoredSplit = {
  id: string; bookingAccountId: string; shareAccountId: string; amount: { toFixed(digits: number): string }; mode: SplitMode; seed: number; position: number;
  serviceDate: Date | null; spreadFrom: Date | null; spreadTo: Date | null;
  shares: { partnerId: string | null; value: { toFixed(digits: number): string } | null }[];
};

export const storedSplitSelect = {
  id: true, bookingAccountId: true, shareAccountId: true, amount: true, mode: true, seed: true, position: true, serviceDate: true, spreadFrom: true, spreadTo: true,
  shares: { orderBy: { position: "asc" }, select: { partnerId: true, value: true } },
} as const;

/** "12.5000" -> "12.5" */
const trimDecimal = (value: string) => value.replace(/(\.\d*?)0+$/, "$1").replace(/\.$/, "");

export type CounterPiece = {
  line: {
    id: string; amount: { toFixed(digits: number): string }; description: string | null; bookingAccountId: string; partnerId: string | null;
    projectId: string | null; position: number; spreadFrom: Date | null; spreadTo: Date | null;
    purposeAccountId?: string | null; splitId?: string | null;
  };
  /** Service day of the accrual journal holding the piece; null for the transaction journal itself. */
  day: string | null;
};

export type CollectedEditorLine = {
  accountId: string; amount: string; description: string | null; partnerId: string | null; projectId: string | null; service: LineService;
  purposeAccountId: string | null; split: EditorSplit | null;
};

/**
 * Rebuilds the editor lines: the monthly shares of an evenly spread line become one line again,
 * and so do all lines of a split (own share and partner shares) when its split is passed in.
 * Without the split, its lines stay separate lines (e.g. for suggestions).
 */
export function collectEditorLines(pieces: CounterPiece[], splits: StoredSplit[] = []): CollectedEditorLine[] {
  const splitById = new Map(splits.map((split) => [split.id, split]));
  const rows = new Map<string, {
    position: number; accountId: string; cents: number; description: string | null; partnerId: string | null; projectId: string | null; service: LineService;
    purposeAccountId: string | null; split: StoredSplit | null; ownPartner: boolean;
  }>();
  for (const { line, day: serviceDay } of pieces) {
    const split = line.splitId ? splitById.get(line.splitId) ?? null : null;
    const spread = line.spreadFrom && line.spreadTo ? { from: line.spreadFrom.toISOString().slice(0, 7), to: line.spreadTo.toISOString().slice(0, 7) } : null;
    const key = split ? `split:${split.id}` : spread ? `spread:${line.position}:${spread.from}:${spread.to}` : line.id;
    const own = split ? line.bookingAccountId === split.bookingAccountId && !line.purposeAccountId : true;
    const row = rows.get(key) ?? {
      position: line.position, accountId: split?.bookingAccountId ?? line.bookingAccountId, cents: 0, description: line.description,
      partnerId: split && !own ? null : line.partnerId, projectId: line.projectId,
      service: split ? splitService(split) : spread ?? (serviceDay ? { date: serviceDay } : null),
      purposeAccountId: split ? null : line.purposeAccountId ?? null, split, ownPartner: own,
    };
    // The partner of a split line is the one of the owner's share (e.g. the restaurant).
    if (split && own && !row.ownPartner) {
      row.partnerId = line.partnerId;
      row.ownPartner = true;
    }
    row.cents += toCents(line.amount.toFixed(2));
    rows.set(key, row);
  }
  // A split whose lines are all gone (amounts of 0) still shows up with its total.
  for (const split of splits) {
    if (rows.has(`split:${split.id}`)) continue;
    rows.set(`split:${split.id}`, {
      position: split.position, accountId: split.bookingAccountId, cents: 0, description: null, partnerId: null, projectId: null,
      service: splitService(split), purposeAccountId: null, split, ownPartner: false,
    });
  }
  return [...rows.values()]
    .sort((a, b) => a.position - b.position)
    .map((row) => ({
      accountId: row.accountId, amount: row.split ? row.split.amount.toFixed(2) : fromCents(row.cents), description: row.description, partnerId: row.partnerId,
      projectId: row.projectId, service: row.service, purposeAccountId: row.purposeAccountId,
      split: row.split ? {
        mode: row.split.mode, shareAccountId: row.split.shareAccountId, seed: row.split.seed,
        shares: row.split.shares.map((share) => ({ partnerId: share.partnerId, value: share.value ? trimDecimal(share.value.toFixed(4)) : null })),
      } : null,
    }));
}

function splitService(split: StoredSplit): LineService {
  if (split.spreadFrom && split.spreadTo) return { from: split.spreadFrom.toISOString().slice(0, 7), to: split.spreadTo.toISOString().slice(0, 7) };
  return split.serviceDate ? { date: split.serviceDate.toISOString().slice(0, 10) } : null;
}
