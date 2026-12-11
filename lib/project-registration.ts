import "server-only";
import { Prisma } from "@/generated/prisma/client";
import { prisma } from "@/lib/prisma";
import { parseAmount, parseDate } from "@/lib/csv-import";
import { accrualSuggestions, fromCents, postingAccountOptions, postingAccountSelect, toCents } from "@/lib/journal";
import { nextPosition } from "@/lib/list-position";
import { readPartnerChoice } from "@/lib/partner-choice";
import { resolvePartnerChoices } from "@/lib/partner-service";
import { splitShareSuggestions } from "@/lib/split";

/** Validation or access error whose message can be shown to the user as is. */
export class RegistrationError extends Error {}

const transactionOptions = { isolationLevel: Prisma.TransactionIsolationLevel.Serializable, timeout: 30000 } as const;
const isoDay = (date: Date) => date.toISOString().slice(0, 10);

/**
 * Suggested Anzahlung for the next Anmeldung of a project: the amount the
 * earlier Anmeldungen used most often; on a tie the one entered last.
 * Expects the Anmeldungen in the order they were entered; amounts in cents, null or 0 for none.
 */
export function suggestDeposit(deposits: (number | null)[]): number | null {
  const counts = new Map<number, { count: number; last: number }>();
  deposits.forEach((cents, index) => {
    if (!cents) return;
    const entry = counts.get(cents) ?? { count: 0, last: 0 };
    counts.set(cents, { count: entry.count + 1, last: index });
  });
  let best: { cents: number; count: number; last: number } | null = null;
  for (const [cents, { count, last }] of counts) {
    if (!best || count > best.count || (count === best.count && last > best.last)) best = { cents, count, last };
  }
  return best?.cents ?? null;
}

/** Anmeldungen and plain Teilnehmer of a project, in the order they were entered, with the suggested Anzahlung. */
export async function loadProjectRegistrations(ownerId: string, projectId: string) {
  const participants = await prisma.projectParticipant.findMany({
    where: { projectId, project: { ownerId } },
    orderBy: [{ position: "asc" }, { number: "asc" }],
    select: {
      id: true, number: true, registeredAt: true, deposit: true,
      partner: { select: { id: true, name: true } },
      journal: { select: { id: true, number: true } },
    },
  });
  const rows = participants.map((item) => ({
    id: item.id, number: item.number, partner: item.partner,
    registeredAt: item.registeredAt ? isoDay(item.registeredAt) : null,
    deposit: item.deposit ? toCents(item.deposit.toFixed(2)) : null,
    journal: item.journal,
  }));
  const entered = rows.filter((row) => row.registeredAt).sort((a, b) => a.number - b.number);
  return { rows, suggestedDeposit: suggestDeposit(entered.map((row) => row.deposit)) };
}

export type ProjectRegistration = Awaited<ReturnType<typeof loadProjectRegistrations>>["rows"][number];

function readInput(input: unknown) {
  const raw = (input ?? {}) as Record<string, unknown>;
  const partner = readPartnerChoice(raw.partner);
  if (!partner) throw new RegistrationError("Bitte wähle einen Partner.");
  const date = parseDate(typeof raw.date === "string" ? raw.date.trim() : "", "YYYY-MM-DD");
  if (!date) throw new RegistrationError("Bitte gib ein gültiges Anmeldedatum an.");
  const typed = typeof raw.deposit === "string" ? raw.deposit.trim() : "";
  let cents = 0;
  if (typed) {
    if (/[+-]/.test(typed)) throw new RegistrationError("Bitte gib die Anzahlung ohne Vorzeichen an.");
    const amount = parseAmount(typed, typed.includes(",") ? "," : ".");
    if (amount === null) throw new RegistrationError("Bitte gib die Anzahlung als Zahl mit höchstens zwei Nachkommastellen an, z. B. 100 oder 99,50.");
    cents = toCents(amount);
  }
  return { partner, date, cents };
}

/**
 * Creates or changes an Anmeldung: the partner becomes a Teilnehmer of the
 * project with the registration day and Anzahlung. An Anzahlung is booked in a
 * linked journal on the registration day, Forderungen gegenüber Personen und
 * Unternehmen an Erhaltene Anzahlungen, both lines with the partner and the
 * project; the journal follows every change and is deleted without an Anzahlung.
 * An existing Teilnehmer without Anmeldung is turned into one.
 */
export async function saveProjectRegistration(ownerId: string, projectId: string, registrationId: string | null, input: unknown) {
  const { partner, date, cents } = readInput(input);
  return prisma.$transaction(async (tx) => {
    const project = await tx.project.findFirst({ where: { id: projectId, ownerId }, select: { id: true, name: true } });
    if (!project) throw new RegistrationError("Projekt nicht gefunden oder kein Zugriff.");
    const [partnerId] = await resolvePartnerChoices(tx, ownerId, [partner]);
    if (!partnerId) throw new RegistrationError("Der Partner wurde nicht gefunden. Bitte wähle ihn erneut aus.");
    const participants = await tx.projectParticipant.findMany({
      where: { projectId }, select: { id: true, partnerId: true, position: true, registeredAt: true, journalId: true },
    });
    const current = registrationId ? participants.find((item) => item.id === registrationId) : participants.find((item) => item.partnerId === partnerId);
    if (registrationId && !current) throw new RegistrationError("Die Anmeldung wurde nicht gefunden. Bitte lade die Seite neu.");
    if (!registrationId && current?.registeredAt) throw new RegistrationError("Dieser Partner ist bereits angemeldet. Bearbeite seine Anmeldung.");
    if (participants.some((item) => item.partnerId === partnerId && item.id !== current?.id)) {
      throw new RegistrationError("Dieser Partner ist bereits Teilnehmer des Projekts.");
    }

    let journalId = current?.journalId ?? null;
    if (cents > 0) {
      const accounts = await tx.bookingAccount.findMany({ where: { ownerId }, select: postingAccountSelect });
      const options = postingAccountOptions(accounts);
      const receivable = splitShareSuggestions(accounts, options).debit;
      const received = accrualSuggestions(accounts, options).inAfter;
      if (!receivable) throw new RegistrationError("Es fehlt ein bebuchbares Konto „Forderungen gegenüber Personen und Unternehmen“.");
      if (!received) throw new RegistrationError("Es fehlt ein bebuchbares Konto „Erhaltene Anzahlungen“ unter den kurzfristigen Verbindlichkeiten.");
      const name = (await tx.partner.findUniqueOrThrow({ where: { id: partnerId }, select: { name: true } })).name;
      const amount = fromCents(cents);
      const lines = [
        { bookingAccountId: receivable, amount, partnerId, projectId, position: 1 },
        { bookingAccountId: received, amount: `-${amount}`, partnerId, projectId, position: 2 },
      ];
      const data = { date, description: `Anmeldung ${name} · ${project.name}` };
      // The linked journal is rewritten as a whole, also if it was edited by hand in the meantime.
      const existing = journalId ? await tx.journal.findFirst({ where: { id: journalId, ownerId, transactionId: null }, select: { id: true } }) : null;
      if (existing) {
        await tx.journalSplit.deleteMany({ where: { journalId: existing.id } });
        await tx.journalLine.deleteMany({ where: { journalId: existing.id } });
        await tx.journal.update({ where: { id: existing.id }, data: { ...data, lines: { create: lines } } });
      } else {
        journalId = (await tx.journal.create({ data: { ...data, ownerId, lines: { create: lines } }, select: { id: true } })).id;
      }
    } else if (journalId) {
      await tx.journal.deleteMany({ where: { id: journalId, ownerId } });
      journalId = null;
    }

    const values = { partnerId, registeredAt: date, deposit: cents > 0 ? fromCents(cents) : null, journalId };
    const saved = current
      ? await tx.projectParticipant.update({ where: { id: current.id }, data: values, select: { id: true } })
      : await tx.projectParticipant.create({ data: { ...values, projectId, position: nextPosition(participants) }, select: { id: true } });
    return { id: saved.id, journalId, date: isoDay(date) };
  }, transactionOptions);
}

/** Removes an Anmeldung (the Teilnehmer) together with its Anzahlung journal. */
export async function deleteProjectRegistration(ownerId: string, registrationId: string) {
  return prisma.$transaction(async (tx) => {
    const registration = await tx.projectParticipant.findFirst({ where: { id: registrationId, project: { ownerId } }, select: { id: true, journalId: true } });
    if (!registration) throw new RegistrationError("Die Anmeldung wurde nicht gefunden. Bitte lade die Seite neu.");
    await tx.projectParticipant.delete({ where: { id: registration.id } });
    if (registration.journalId) await tx.journal.deleteMany({ where: { id: registration.journalId, ownerId } });
  }, transactionOptions);
}
