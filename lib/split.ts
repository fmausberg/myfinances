/**
 * Aufteilen (Splitwise): shares one editor line between the owner and partners.
 * Shared by the editor (live preview) and lib/journal-service.ts (saving), so
 * both compute the same cents.
 */
import type { BookingAccountType } from "@/generated/prisma/enums";
import type { PostingAccountOption, PostingAccountSource } from "@/lib/journal";

export type SplitMode = "EQUAL" | "AMOUNT" | "SHARES" | "PERCENT";

export const splitModes: Record<SplitMode, { label: string; hint: string; unit: string }> = {
  EQUAL: { label: "Gleichmäßig", hint: "Jede Person trägt gleich viel.", unit: "" },
  AMOUNT: { label: "Beträge", hint: "Feste Beträge je Partner; du trägst den Rest.", unit: "€" },
  SHARES: { label: "Anteile", hint: "Gewichte, z. B. Nächte oder Personen je Partei.", unit: "×" },
  PERCENT: { label: "Prozent", hint: "Prozentsätze, zusammen 100 %.", unit: "%" },
};

/** Account types the partners' shares may be booked on. */
export const splitShareAccountTypes: BookingAccountType[] = ["RECEIVABLES", "LIABILITIES"];
/** Account types a purpose (Zweck) may name. */
export const purposeAccountTypes: BookingAccountType[] = ["EXPENSES", "INCOME"];

export const MAX_SPLIT_PARTICIPANTS = 50;

/** One participant as computed; value is cents (AMOUNT) or a weight scaled by 10^4 (SHARES, PERCENT), null where not used. */
export type SplitParticipant = { owner: boolean; value: bigint | null };

const SCALE = BigInt(10_000);

/** "12,5" or "12.5" -> 125000 (four decimals, as bigint); null when invalid or negative. */
export function parseWeight(raw: string): bigint | null {
  let value = raw.replace(/\s/g, "");
  if (!value) return null;
  if (value.includes(",")) value = value.replace(/\./g, "").replace(",", ".");
  const match = /^(\d{1,12})(?:\.(\d{1,4}))?$/.exec(value);
  if (!match) return null;
  return BigInt(match[1]) * SCALE + BigInt((match[2] ?? "").padEnd(4, "0"));
}

/** "12,50" -> 1250 (cents, as bigint); null when invalid or negative. At most two decimals. */
export function parseShareAmount(raw: string): bigint | null {
  const weight = parseWeight(raw);
  if (weight === null || weight % BigInt(100) !== BigInt(0)) return null;
  return weight / BigInt(100);
}

/** 125000 -> "12,5" for editing. */
export function formatWeight(value: bigint) {
  const integer = value / SCALE;
  const decimals = String(value % SCALE).padStart(4, "0").replace(/0+$/, "");
  return decimals ? `${integer},${decimals}` : String(integer);
}

/** Small deterministic PRNG (mulberry32), so a split keeps its cents when saved again. */
function random(seed: number) {
  let state = seed >>> 0;
  return () => {
    state = (state + 0x6d2b79f5) >>> 0;
    let t = state;
    t = Math.imul(t ^ (t >>> 15), t | 1);
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

export const newSplitSeed = () => Math.floor(Math.random() * 2_147_483_647);

/**
 * Cents per participant (same order), signed like totalCents, or an error text.
 * Weighted modes round down; of the leftover cents the owner (who paid) takes
 * the first, the others go to randomly chosen partners, at most one each.
 * AMOUNT: partners have fixed amounts, the owner takes the rest; without the
 * owner the amounts must add up to the total.
 */
export function computeSplit(totalCents: number, mode: SplitMode, participants: SplitParticipant[], seed: number): { cents: number[] } | { error: string } {
  if (!participants.length) return { error: "Bitte wähle mindestens eine Person." };
  if (participants.filter((item) => item.owner).length > 1) return { error: "Du kannst nur einmal teilnehmen." };
  const sign = totalCents < 0 ? -1 : 1;
  const total = BigInt(Math.abs(totalCents));
  const ownerIndex = participants.findIndex((item) => item.owner);

  if (mode === "AMOUNT") {
    const amounts = participants.map((item) => (item.owner ? BigInt(0) : item.value));
    if (amounts.some((value) => value === null)) return { error: "Bitte gib für jeden Partner einen gültigen Betrag an." };
    const fixed = amounts.reduce<bigint>((sum, value) => sum + value!, BigInt(0));
    if (ownerIndex >= 0) {
      if (fixed > total) return { error: `Die Beträge der Partner übersteigen den Gesamtbetrag um ${formatCents(fixed - total)}.` };
      amounts[ownerIndex] = total - fixed;
    } else if (fixed !== total) {
      return { error: `Die Beträge ergeben ${formatCents(fixed)} statt ${formatCents(total)}.` };
    }
    return { cents: amounts.map((value) => sign * Number(value!)) };
  }

  const weights = participants.map((item) => (mode === "EQUAL" ? SCALE : item.value));
  if (weights.some((value) => value === null)) return { error: `Bitte gib für jede Person ${mode === "PERCENT" ? "einen Prozentsatz" : "einen Anteil"} an.` };
  const sum = weights.reduce<bigint>((acc, value) => acc + value!, BigInt(0));
  if (mode === "PERCENT" && sum !== BigInt(100) * SCALE) return { error: `Die Prozentsätze ergeben ${formatWeight(sum)} % statt 100 %.` };
  if (sum === BigInt(0)) return { error: "Mindestens ein Anteil muss größer als 0 sein." };
  const shares = weights.map((weight) => (total * weight!) / sum);
  let rest = total - shares.reduce((acc, value) => acc + value, BigInt(0));
  if (rest > BigInt(0) && ownerIndex >= 0 && weights[ownerIndex]! > BigInt(0)) {
    shares[ownerIndex]++;
    rest--;
  }
  if (rest > BigInt(0)) {
    const candidates = participants.flatMap((item, index) => (!item.owner && weights[index]! > BigInt(0) ? [index] : []));
    const next = random(seed);
    for (let index = candidates.length - 1; index > 0; index--) {
      const other = Math.floor(next() * (index + 1));
      [candidates[index], candidates[other]] = [candidates[other], candidates[index]];
    }
    // rest is smaller than the number of positive weights; the owner may have taken one already.
    for (const index of candidates.slice(0, Number(rest))) shares[index]++;
  }
  return { cents: shares.map((value) => sign * Number(value)) };
}

function formatCents(cents: bigint) {
  return `${cents / BigInt(100)},${String(cents % BigInt(100)).padStart(2, "0")} €`;
}

/**
 * Default account for the partners' shares: an expense shared out becomes a
 * receivable, an income shared out a liability. Prefers the standard accounts
 * for partners, else any postable account of that type with such a name.
 */
export function splitShareSuggestions(accounts: PostingAccountSource[], options: PostingAccountOption[]) {
  const postable = new Set(options.map((option) => option.id));
  const candidates = accounts.filter((account) => postable.has(account.id));
  const find = (type: BookingAccountType, code: string, word: string) =>
    candidates.find((account) => account.template?.code === code)?.id
    ?? candidates.find((account) => account.type === type && account.name.toLowerCase().includes(word))?.id
    ?? null;
  return {
    debit: find("RECEIVABLES", "Forderungen gegenüber Personen und Unternehmen", "personen"),
    credit: find("LIABILITIES", "Verbindlichkeiten gegenüber Personen und Unternehmen", "personen"),
  };
}
