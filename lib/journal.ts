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
  template: { isArchived: boolean } | null;
  bucket: { id: string } | null;
};

export const postingAccountSelect = {
  id: true, number: true, name: true, type: true, position: true, parentId: true, isPostable: true, isArchived: true,
  template: { select: { isArchived: true } },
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
