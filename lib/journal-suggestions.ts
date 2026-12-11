import "server-only";
import { prisma } from "@/lib/prisma";
import {
  collectEditorLines, fromCents, isJournalBalanced, postingAccountOptions, postingAccountSelect, storedSplitSelect, toCents, type EditorSplit, type LineService,
} from "@/lib/journal";

/**
 * Buchungsvorschläge: when a transaction is booked for the first time, its counter
 * lines are prefilled from the most similar transaction the user has booked
 * before (same partner, IBAN or name, similar amount, text and day of month).
 * Nothing is written: the editor shows the suggestion and the user saves it.
 */

export type SuggestedLine = {
  accountId: string; amount: string; description: string | null; partnerId: string | null; projectId: string | null; service: LineService;
  purposeAccountId: string | null;
  /** Aufteilung of the template line; its shares follow the new amount. */
  split: EditorSplit | null;
};

/** How the amounts were derived from the template. */
export type AmountMode = "same" | "single" | "remainder" | "proportional";

export type JournalSuggestion = {
  sourceJournalId: string;
  sourceJournalNumber: number;
  /** Date of the template transaction, "YYYY-MM-DD". */
  sourceDate: string;
  sourceAmount: string;
  counterpartyName: string | null;
  /** Booked transactions that follow the same pattern. */
  occurrences: number;
  amountMode: AmountMode;
  /** Account label of the line that took the remainder, for amountMode "remainder". */
  remainderAccountId: string | null;
  lines: SuggestedLine[];
};

const MAX_SUGGESTIONS = 3;
const CANDIDATES = 200;
/** Minimum score of a template; identity signals alone (partner, IBAN, name) pass it. */
const MIN_SCORE = 30;

// ---------------------------------------------------------------- matching

const legalForms = new Set([
  "gmbh", "mbh", "ag", "kg", "kgaa", "ohg", "gbr", "ug", "se", "co", "ev", "eg", "ltd", "inc", "llc", "sarl", "bv", "nv", "sa", "und", "the", "der", "die", "das",
  "sagt", "danke", "fil", "filiale", "markt", "de", "www", "com",
]);

/** Words of a name or text, lower case without umlauts, digits, punctuation and legal forms. */
export function words(value: string | null | undefined, minLength = 2) {
  if (!value) return [];
  const normalized = value.toLowerCase()
    .replace(/ä/g, "ae").replace(/ö/g, "oe").replace(/ü/g, "ue").replace(/ß/g, "ss")
    .normalize("NFKD").replace(/[̀-ͯ]/g, "")
    .replace(/[^a-z]+/g, " ");
  return [...new Set(normalized.split(" ").filter((word) => word.length >= minLength && !legalForms.has(word)))];
}

/** Share of common words, 0..1. */
export function similarity(a: string[], b: string[]) {
  if (!a.length || !b.length) return 0;
  const set = new Set(a);
  const common = b.filter((word) => set.has(word)).length;
  return common / (a.length + b.length - common);
}

const ibanPattern = /\b[A-Z]{2}\d{2}(?:\s?[A-Z0-9]){11,30}\b/g;

/**
 * IBANs of the counterparty found in the raw import row. Columns of the own
 * account (Auftragskonto, eigenes Konto) are skipped, they are the same on every row.
 */
export function counterpartyIbans(importData: unknown) {
  if (!importData || typeof importData !== "object" || Array.isArray(importData)) return [];
  const ibans = new Set<string>();
  for (const [key, value] of Object.entries(importData as Record<string, unknown>)) {
    if (typeof value !== "string" || !/iban|konto/i.test(key) || /auftragskonto|eigen|own|account holder/i.test(key)) continue;
    for (const match of value.toUpperCase().match(ibanPattern) ?? []) ibans.add(match.replace(/\s/g, ""));
  }
  return [...ibans];
}

export type MatchSubject = {
  bucketId: string; amountCents: number; occurredAt: Date; counterpartyId: string | null; counterpartyName: string | null;
  description: string | null; reference: string | null; importData: unknown;
};

function features(subject: MatchSubject) {
  return {
    name: words(subject.counterpartyName),
    text: words([subject.description, subject.reference].filter(Boolean).join(" "), 3),
    ibans: counterpartyIbans(subject.importData),
  };
}

const MONTH = 30 * 24 * 60 * 60 * 1000;

/** Score of a booked transaction as template for the target; 0 when it is not similar enough. */
export function matchScore(target: MatchSubject, candidate: MatchSubject, now = target.occurredAt) {
  if (Math.sign(target.amountCents) !== Math.sign(candidate.amountCents)) return 0;
  const a = features(target);
  const b = features(candidate);
  let identity = 0;
  if (target.counterpartyId && target.counterpartyId === candidate.counterpartyId) identity = Math.max(identity, 50);
  if (a.ibans.some((iban) => b.ibans.includes(iban))) identity = Math.max(identity, 45);
  const name = similarity(a.name, b.name);
  if (name === 1) identity = Math.max(identity, 35);
  else if (name >= 0.5) identity = Math.max(identity, 20);
  const text = similarity(a.text, b.text);

  const exact = target.amountCents === candidate.amountCents;
  const deviation = Math.abs(target.amountCents - candidate.amountCents) / Math.abs(candidate.amountCents);
  const amount = exact ? 25 : deviation <= 0.1 ? 10 : deviation <= 0.3 ? 4 : 0;
  const dayGap = Math.abs(target.occurredAt.getUTCDate() - candidate.occurredAt.getUTCDate());
  const sameDay = Math.min(dayGap, 31 - dayGap) <= 3;

  // Without a common partner, IBAN, name or text only a standing order (same amount, same day of month) qualifies.
  if (!identity && text < 0.5 && !(exact && sameDay)) return 0;
  const age = Math.abs(now.getTime() - candidate.occurredAt.getTime()) / MONTH;
  const score = identity + amount + text * 15 + (sameDay ? 5 : 0) + (target.bucketId === candidate.bucketId ? 5 : 0) - Math.min(age * 0.5, 10);
  return score >= MIN_SCORE ? score : 0;
}

// ---------------------------------------------------------------- amounts

/**
 * Fits the counter line amounts of the template (cents, signed) to the new total.
 * Equal totals keep the amounts; a single line takes the total. Otherwise the
 * largest line takes the difference when it changes by at most a fifth (e.g. a
 * loan rate whose Tilgung grows while the Zinsen shrink), else all lines are
 * scaled proportionally with rounding cents on the largest line.
 */
export function distributeCents(cents: number[], total: number): { cents: number[]; mode: AmountMode; remainderIndex: number | null } {
  const sum = cents.reduce((acc, value) => acc + value, 0);
  if (sum === total) return { cents, mode: "same", remainderIndex: null };
  if (cents.length === 1) return { cents: [total], mode: "single", remainderIndex: null };
  const largest = cents.reduce((best, value, index) => (Math.abs(value) > Math.abs(cents[best]) ? index : best), 0);
  const remainder = cents[largest] + total - sum;
  if (Math.sign(remainder) === Math.sign(cents[largest]) && Math.abs(remainder - cents[largest]) <= Math.abs(cents[largest]) / 5) {
    return { cents: cents.map((value, index) => (index === largest ? remainder : value)), mode: "remainder", remainderIndex: largest };
  }
  if (sum === 0) return { cents: cents.map((value, index) => (index === largest ? value + total : value)), mode: "remainder", remainderIndex: largest };
  const scaled = cents.map((value) => Math.round((value * total) / sum));
  scaled[largest] += total - scaled.reduce((acc, value) => acc + value, 0);
  return { cents: scaled, mode: "proportional", remainderIndex: null };
}

// ---------------------------------------------------------------- dates

const isoDay = (date: Date) => date.toISOString().slice(0, 10);
const monthIndex = (value: string) => Number(value.slice(0, 4)) * 12 + Number(value.slice(5, 7)) - 1;
const formatIndex = (index: number) => `${Math.floor(index / 12)}-${String((index % 12) + 1).padStart(2, "0")}`;

/** Moves a Leistungsdatum by the distance between the template and the new payment. */
export function shiftService(service: LineService, from: Date, to: Date): LineService {
  if (!service) return null;
  if ("date" in service) {
    const days = Math.round((to.getTime() - from.getTime()) / 86_400_000);
    return { date: isoDay(new Date(new Date(service.date + "T00:00:00Z").getTime() + days * 86_400_000)) };
  }
  const months = monthIndex(isoDay(to)) - monthIndex(isoDay(from));
  return { from: formatIndex(monthIndex(service.from) + months), to: formatIndex(monthIndex(service.to) + months) };
}

// ---------------------------------------------------------------- query

const lineSelect = {
  id: true, amount: true, description: true, isTransactionLine: true, isClearingLine: true, bookingAccountId: true, partnerId: true, projectId: true,
  position: true, spreadFrom: true, spreadTo: true, purposeAccountId: true, splitId: true,
} as const;

const subjectSelect = {
  id: true, bucketId: true, amount: true, occurredAt: true, counterpartyId: true, counterpartyName: true, description: true, reference: true, importData: true,
} as const;

const candidateSelect = {
  ...subjectSelect,
  journal: {
    select: {
      id: true, number: true,
      lines: { select: lineSelect },
      splits: { select: storedSplitSelect },
      accruals: { select: { date: true, lines: { select: lineSelect } } },
    },
  },
} as const;

type Subject = { amount: { toFixed(digits: number): string } } & Omit<MatchSubject, "amountCents">;
const toSubject = <T extends Subject>(row: T): MatchSubject => ({ ...row, amountCents: toCents(row.amount.toFixed(2)) });

const isCounter = (line: { isTransactionLine: boolean; isClearingLine: boolean }) => !line.isTransactionLine && !line.isClearingLine;

/**
 * Up to three suggestions for the counter lines of a transaction, best first,
 * one per booking pattern (accounts, partners, projects). Empty for unknown
 * transactions and balance adjustments.
 */
export async function suggestJournalLines(ownerId: string, transactionId: string): Promise<JournalSuggestion[]> {
  const target = await prisma.transaction.findFirst({
    where: { id: transactionId, bucket: { ownerId }, source: { not: "BALANCE_ADJUSTMENT" } },
    select: subjectSelect,
  });
  if (!target || target.amount.isZero()) return [];
  const subject = toSubject(target);
  const base = {
    id: { not: target.id }, bucket: { ownerId }, source: { not: "BALANCE_ADJUSTMENT" as const },
    amount: subject.amountCents < 0 ? { lt: 0 } : { gt: 0 }, journal: { isNot: null },
  };
  const nameWord = words(target.counterpartyName, 3)[0];
  const identity = [
    ...(target.counterpartyId ? [{ counterpartyId: target.counterpartyId }] : []),
    ...(nameWord ? [{ counterpartyName: { contains: nameWord, mode: "insensitive" as const } }] : []),
    { amount: target.amount },
  ];
  const [matches, recent, accounts] = await Promise.all([
    prisma.transaction.findMany({ where: { ...base, OR: identity }, orderBy: { occurredAt: "desc" }, take: CANDIDATES, select: candidateSelect }),
    // Recent bookings of the same bucket, to catch matches by IBAN or text only.
    prisma.transaction.findMany({ where: { ...base, bucketId: target.bucketId }, orderBy: { occurredAt: "desc" }, take: CANDIDATES, select: candidateSelect }),
    prisma.bookingAccount.findMany({ where: { ownerId }, select: postingAccountSelect }),
  ]);
  const postable = new Set(postingAccountOptions(accounts).map((option) => option.id));

  const seen = new Set<string>();
  const patterns = new Map<string, { score: number; occurredAt: Date; occurrences: number; build: () => JournalSuggestion | null }>();
  for (const candidate of [...matches, ...recent]) {
    if (seen.has(candidate.id) || !candidate.journal) continue;
    seen.add(candidate.id);
    const journal = candidate.journal;
    if (!isJournalBalanced(journal.lines)) continue;
    const score = matchScore(subject, toSubject(candidate));
    if (!score) continue;
    const pieces = [
      ...journal.lines.filter(isCounter).map((line) => ({ line, day: null as string | null })),
      ...journal.accruals.flatMap((accrual) => accrual.lines.filter(isCounter).map((line) => ({ line, day: isoDay(accrual.date) }))),
    ];
    const lines = collectEditorLines(pieces, journal.splits).filter((line) => toCents(line.amount) !== 0);
    if (!lines.length || lines.some((line) => !postable.has(line.accountId) || (line.split && !postable.has(line.split.shareAccountId)))) continue;
    // The partner of the template transaction becomes the partner of the new one.
    const partnerOf = (id: string | null) => (id && id === candidate.counterpartyId ? "@transaction" : id);
    const key = lines.map((line) => `${line.accountId}|${partnerOf(line.partnerId) ?? ""}|${line.projectId ?? ""}`).sort().join(";");
    const existing = patterns.get(key);
    if (existing) {
      existing.occurrences++;
      if (score <= existing.score) continue;
    }
    patterns.set(key, {
      score, occurredAt: candidate.occurredAt, occurrences: existing?.occurrences ?? 1,
      build: () => {
        const fitted = distributeCents(lines.map((line) => toCents(line.amount)), -subject.amountCents);
        const suggested = lines.map((line, index) => ({
          ...line,
          amount: fromCents(fitted.cents[index]),
          partnerId: partnerOf(line.partnerId) === "@transaction" ? target.counterpartyId : line.partnerId,
          service: shiftService(line.service, candidate.occurredAt, target.occurredAt),
        })).filter((line) => toCents(line.amount) !== 0);
        if (!suggested.length) return null;
        return {
          sourceJournalId: journal.id, sourceJournalNumber: journal.number, sourceDate: isoDay(candidate.occurredAt), sourceAmount: candidate.amount.toFixed(2),
          counterpartyName: candidate.counterpartyName, occurrences: 0, amountMode: fitted.mode,
          remainderAccountId: fitted.remainderIndex === null ? null : lines[fitted.remainderIndex].accountId,
          lines: suggested,
        };
      },
    });
  }
  // Patterns booked more often win close calls: up to 10 points for repetition.
  return [...patterns.values()]
    .map((pattern) => ({ ...pattern, rank: pattern.score + Math.min((pattern.occurrences - 1) * 2, 10) }))
    .sort((a, b) => b.rank - a.rank || b.occurredAt.getTime() - a.occurredAt.getTime())
    .slice(0, MAX_SUGGESTIONS)
    .flatMap((pattern) => {
      const suggestion = pattern.build();
      return suggestion ? [{ ...suggestion, occurrences: pattern.occurrences }] : [];
    });
}
