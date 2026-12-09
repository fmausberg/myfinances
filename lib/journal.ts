import type { BookingAccountType } from "@/generated/prisma/enums";
import { bookingAccountGroups } from "@/lib/booking-account-types";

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

export const accrualCases: Record<AccrualCase, { type: BookingAccountType; templateCode: string; label: string }> = {
  outBefore: { type: "LIABILITIES", templateCode: "Offene Rechnungen", label: "Verbindlichkeit" },
  outAfter: { type: "PREPAYMENTS", templateCode: "Geleistete Anzahlungen", label: "geleistete Anzahlung" },
  inBefore: { type: "RECEIVABLES", templateCode: "Ausstehende Einnahmen", label: "Forderung" },
  inAfter: { type: "LIABILITIES", templateCode: "Erhaltene Anzahlungen", label: "erhaltene Anzahlung" },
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
