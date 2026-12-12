import "server-only";
import { createHash } from "node:crypto";
import type { Prisma } from "@/generated/prisma/client";
import { prisma } from "@/lib/prisma";
import { lockBucket, recalculateBalances, syncTransactionJournals } from "@/lib/balance-service";
import {
  MANUAL_FIELDS, MATCH_WINDOW_DAYS, UNMATCHED_MANUAL, absorbBankValues, dayDistance, matchRange, restoreManualBookings,
} from "@/lib/transaction-merge";
import {
  MAX_FILE_BYTES, columnLabel, detectDelimiter, detectHeaderRow, isBlankRow, mapRows, parseCsv, validateMapping,
  type CsvMapping, type ImportIssue, type MappedRow,
} from "@/lib/csv-import";

export class ImportError extends Error {}

/** What is persisted in TransactionImport.mapping: the mapping plus the header row it was made for. */
export type StoredMapping = CsvMapping & { headers: string[] };

/** Bank exports are UTF-8 or (very often in Germany) Windows-1252/ISO-8859-1. */
export function decodeFile(bytes: Uint8Array): { text: string; encoding: string } {
  try {
    return { text: new TextDecoder("utf-8", { fatal: true }).decode(bytes), encoding: "UTF-8" };
  } catch {
    return { text: new TextDecoder("windows-1252").decode(bytes), encoding: "Windows-1252" };
  }
}

export async function createOwnedImport(ownerId: string, form: FormData) {
  const bucketId = form.get("bucketId");
  const file = form.get("file");
  if (typeof bucketId !== "string" || !bucketId) throw new ImportError("Bitte wähle einen Bucket.");
  if (!(file instanceof File) || file.size === 0) throw new ImportError("Bitte wähle eine CSV-Datei aus.");
  if (file.size > MAX_FILE_BYTES) throw new ImportError("Die Datei ist größer als 5 MB.");
  if (!/\.(csv|txt)$/i.test(file.name)) throw new ImportError("Bitte lade eine .csv- oder .txt-Datei hoch.");

  const bucket = await prisma.bucket.findFirst({ where: { id: bucketId, ownerId, bookingAccount: { ownerId } }, select: { id: true } });
  if (!bucket) throw new ImportError("Bucket nicht gefunden oder kein Zugriff.");

  const bytes = new Uint8Array(await file.arrayBuffer());
  if (bytes.includes(0)) throw new ImportError("Die Datei ist keine Textdatei. Exportiere die Umsätze bitte als CSV (nicht als Excel).");
  const { text, encoding } = decodeFile(bytes);
  const rows = parseCsv(text, detectDelimiter(text));
  const headerRow = detectHeaderRow(rows);
  const width = rows[headerRow]?.length ?? 0;
  if (width < 2) throw new ImportError("In der Datei wurde keine Tabelle mit mehreren Spalten erkannt.");
  if (!rows.slice(headerRow + 1).some((row) => !isBlankRow(row))) throw new ImportError("Die Datei enthält keine Umsatzzeilen.");

  return prisma.transactionImport.create({
    data: { ownerId, bucketId: bucket.id, fileName: file.name.slice(0, 255), fileSize: file.size, encoding, content: text },
    select: { id: true },
  });
}

/** Stable synthetic ID for banks without transaction IDs; `occurrence` keeps identical same-day bookings apart. */
function fingerprint(row: MappedRow, occurrence: number) {
  const key = JSON.stringify([
    row.occurredAt.toISOString(), row.valueDate?.toISOString() ?? null, row.amount,
    row.counterpartyName, row.description, row.reference, occurrence,
  ]);
  return "fp:" + createHash("sha256").update(key).digest("hex").slice(0, 40);
}

function importDataKeys(headers: string[]) {
  const seen = new Map<string, number>();
  return headers.map((_, index) => {
    const label = columnLabel(headers, index);
    const count = (seen.get(label) ?? 0) + 1;
    seen.set(label, count);
    return count === 1 ? label : `${label} (${count})`;
  });
}

type PreparedRow = { line: number; row: MappedRow; data: Prisma.TransactionCreateManyInput };

/** Maps the file with the given mapping; returns the new rows and the issues of all others. */
async function prepareImport(ownerId: string, id: string, input: unknown) {
  const record = await prisma.transactionImport.findFirst({
    where: { id, ownerId, bucket: { ownerId } },
    select: { id: true, bucketId: true, status: true, content: true },
  });
  if (!record) throw new ImportError("Import nicht gefunden oder kein Zugriff.");
  if (record.status !== "PENDING") throw new ImportError("Dieser Import wurde bereits ausgeführt.");

  const preliminary = validateMapping(input);
  if (typeof preliminary === "string") throw new ImportError(preliminary);
  const rows = parseCsv(record.content, preliminary.delimiter);
  const headers = rows[preliminary.headerRow];
  if (!headers) throw new ImportError("Die gewählte Kopfzeile existiert nicht.");
  const mapping = validateMapping(input, headers.length);
  if (typeof mapping === "string") throw new ImportError(mapping);

  const keys = importDataKeys(headers);
  const issues: ImportIssue[] = [];
  const candidates: { line: number; values: string[]; row: MappedRow; externalId: string }[] = [];
  const occurrences = new Map<string, number>();
  const seen = new Map<string, number>();

  for (const result of mapRows(rows, mapping)) {
    if (!result.ok) {
      issues.push({ line: result.line, kind: "error", message: result.error, values: result.values });
      continue;
    }
    let externalId = result.row.externalId;
    if (!externalId) {
      const base = fingerprint(result.row, 0);
      const occurrence = occurrences.get(base) ?? 0;
      occurrences.set(base, occurrence + 1);
      externalId = fingerprint(result.row, occurrence);
    }
    const firstLine = seen.get(externalId);
    if (firstLine !== undefined) {
      issues.push({ line: result.line, kind: "duplicate", message: `Doppelt in dieser Datei (wie Zeile ${firstLine}).`, values: result.values });
      continue;
    }
    seen.set(externalId, result.line);
    candidates.push({ line: result.line, values: result.values, row: result.row, externalId });
  }

  const existing = new Set<string>();
  const ids = candidates.map((candidate) => candidate.externalId);
  for (let index = 0; index < ids.length; index += 1000) {
    const found = await prisma.transaction.findMany({
      where: { bucketId: record.bucketId, externalId: { in: ids.slice(index, index + 1000) } },
      select: { externalId: true },
    });
    for (const item of found) if (item.externalId) existing.add(item.externalId);
  }

  const prepared: PreparedRow[] = [];
  for (const { line, values, row, externalId } of candidates) {
    if (existing.has(externalId)) {
      issues.push({ line, kind: "duplicate", message: "Bereits in diesem Bucket vorhanden.", values });
      continue;
    }
    prepared.push({ line, row, data: {
      bucketId: record.bucketId, importId: record.id, source: "FILE_IMPORT", externalId,
      amount: row.amount, occurredAt: row.occurredAt, valueDate: row.valueDate,
      counterpartyName: row.counterpartyName, description: row.description, reference: row.reference,
      importData: Object.fromEntries(keys.map((key, index) => [key, values[index] ?? ""])),
    } });
  }
  issues.sort((a, b) => a.line - b.line);
  return { record, mapping, headers, issues, prepared };
}

/** A new row of the file with the manual bookings it could be merged with (Abgleich). */
export type ImportMatch = {
  line: number;
  occurredAt: string;
  amount: string;
  counterpartyName: string | null;
  description: string | null;
  candidates: { id: string; number: number; occurredAt: string; amount: string; description: string | null; counterpartyName: string | null; hasJournal: boolean }[];
  /** Preselected candidate: only when row and booking match each other and nothing else. */
  suggested: string | null;
};

/**
 * Pairs new rows with manual bookings of the bucket not yet merged: same
 * amount, at most MATCH_WINDOW_DAYS apart, closest first.
 */
async function findMatches(bucketId: string, prepared: PreparedRow[]): Promise<ImportMatch[]> {
  if (prepared.length === 0) return [];
  const times = prepared.map(({ row }) => row.occurredAt.getTime());
  const manual = await prisma.transaction.findMany({
    where: { bucketId, ...UNMATCHED_MANUAL, occurredAt: matchRange(new Date(Math.min(...times)), new Date(Math.max(...times))) },
    orderBy: [{ occurredAt: "asc" }, { number: "asc" }],
    select: { id: true, number: true, occurredAt: true, amount: true, description: true, counterpartyName: true, journal: { select: { id: true } } },
  });
  if (manual.length === 0) return [];
  const matches: ImportMatch[] = [];
  for (const { line, row } of prepared) {
    const candidates = manual
      .filter((item) => item.amount.equals(row.amount) && dayDistance(item.occurredAt, row.occurredAt) <= MATCH_WINDOW_DAYS)
      .sort((a, b) => dayDistance(a.occurredAt, row.occurredAt) - dayDistance(b.occurredAt, row.occurredAt));
    if (candidates.length === 0) continue;
    matches.push({
      line, occurredAt: row.occurredAt.toISOString(), amount: row.amount, counterpartyName: row.counterpartyName, description: row.description,
      candidates: candidates.map((item) => ({
        id: item.id, number: item.number, occurredAt: item.occurredAt.toISOString(), amount: item.amount.toFixed(2),
        description: item.description, counterpartyName: item.counterpartyName, hasJournal: !!item.journal,
      })),
      suggested: null,
    });
  }
  const uses = new Map<string, number>();
  for (const match of matches) for (const candidate of match.candidates) uses.set(candidate.id, (uses.get(candidate.id) ?? 0) + 1);
  for (const match of matches) {
    if (match.candidates.length === 1 && uses.get(match.candidates[0].id) === 1) match.suggested = match.candidates[0].id;
  }
  return matches;
}

/** Abgleich-Vorschläge for the wizard: new rows of the file that fit manual bookings. */
export async function previewOwnedImportMatches(ownerId: string, id: string, input: unknown) {
  const { record, prepared } = await prepareImport(ownerId, id, input);
  return findMatches(record.bucketId, prepared);
}

/** Reads the chosen merges ([{ line, transactionId }]) and checks each against the current candidates. */
function readMerges(input: unknown, matches: ImportMatch[]) {
  if (input === undefined || input === null) return new Map<number, string>();
  if (!Array.isArray(input) || input.length > 100_000) throw new ImportError("Ungültige Auswahl für den Abgleich.");
  const byLine = new Map(matches.map((match) => [match.line, match]));
  const chosen = new Map<number, string>();
  const used = new Set<string>();
  for (const item of input) {
    const line = (item as { line?: unknown })?.line, transactionId = (item as { transactionId?: unknown })?.transactionId;
    if (typeof line !== "number" || typeof transactionId !== "string") throw new ImportError("Ungültige Auswahl für den Abgleich.");
    if (!byLine.get(line)?.candidates.some((candidate) => candidate.id === transactionId)) {
      throw new ImportError(`Zeile ${line} passt nicht (mehr) zur gewählten manuellen Buchung. Bitte prüfe den Abgleich erneut.`);
    }
    if (chosen.has(line) || used.has(transactionId)) throw new ImportError("Jede manuelle Buchung kann nur mit einer Zeile abgeglichen werden.");
    chosen.set(line, transactionId);
    used.add(transactionId);
  }
  return chosen;
}

/**
 * Imports the file. merges ([{ line, transactionId }]) names the rows that are
 * merged into manual bookings instead of being created (Abgleich).
 */
export async function executeOwnedImport(ownerId: string, id: string, input: unknown, merges?: unknown) {
  const { record, mapping, headers, issues, prepared } = await prepareImport(ownerId, id, input);
  const chosen = readMerges(merges, merges ? await findMatches(record.bucketId, prepared) : []);
  const data = prepared.filter(({ line }) => !chosen.has(line)).map(({ data }) => data);
  const merged = prepared.filter(({ line }) => chosen.has(line));

  return prisma.$transaction(async (tx) => {
    await lockBucket(tx, record.bucketId);
    // Claiming the PENDING row first makes a double submit fail instead of importing twice.
    const claimed = await tx.transactionImport.updateMany({
      where: { id: record.id, ownerId, status: "PENDING" },
      data: { status: "COMPLETED", completedAt: new Date() },
    });
    if (claimed.count !== 1) throw new ImportError("Dieser Import wurde bereits ausgeführt.");
    const manual = new Map((await tx.transaction.findMany({
      where: { id: { in: [...chosen.values()] }, bucketId: record.bucketId, ...UNMATCHED_MANUAL },
      select: MANUAL_FIELDS,
    })).map((item) => [item.id, item]));
    for (const { line, data: row } of merged) {
      const target = manual.get(chosen.get(line)!);
      if (!target) throw new ImportError("Eine gewählte manuelle Buchung wurde inzwischen geändert oder bereits abgeglichen. Bitte prüfe den Abgleich erneut.");
      await absorbBankValues(tx, target, {
        source: "FILE_IMPORT", externalId: row.externalId ?? null, importId: record.id,
        importData: row.importData as Prisma.InputJsonValue, amount: row.amount as string, occurredAt: row.occurredAt as Date,
        valueDate: (row.valueDate ?? null) as Date | null, counterpartyName: row.counterpartyName ?? null,
        description: row.description ?? null, reference: row.reference ?? null,
      });
    }
    let importedCount = 0;
    for (let index = 0; index < data.length; index += 1000) {
      // skipDuplicates covers rows another import inserted after our duplicate check.
      importedCount += (await tx.transaction.createMany({ data: data.slice(index, index + 1000), skipDuplicates: true })).count;
    }
    const duplicateCount = issues.filter((issue) => issue.kind === "duplicate").length + data.length - importedCount;
    const errorCount = issues.length - issues.filter((issue) => issue.kind === "duplicate").length;
    const stored: StoredMapping = { ...mapping, headers };
    // New bookings shift the difference of the next balance checkpoint after them;
    // merged ones take the bank's amount and date, which their journals follow.
    await recalculateBalances(tx, record.bucketId);
    await syncTransactionJournals(tx, record.bucketId);
    const result = await tx.transactionImport.update({
      where: { id: record.id },
      data: { mapping: stored, importedCount, duplicateCount, errorCount, issues },
      select: { id: true, importedCount: true, duplicateCount: true, errorCount: true },
    });
    return { ...result, mergedCount: merged.length };
  }, { timeout: 60000 });
}

/**
 * Deletes an import; for a completed one this also removes the transactions it
 * created. Manual bookings merged with its rows become manual bookings again.
 */
export async function deleteOwnedImport(ownerId: string, id: string) {
  return prisma.$transaction(async (tx) => {
    const record = await tx.transactionImport.findFirst({ where: { id, ownerId }, select: { id: true, bucketId: true } });
    if (!record) throw new ImportError("Import nicht gefunden oder kein Zugriff.");
    await lockBucket(tx, record.bucketId);
    await restoreManualBookings(tx, { importId: record.id, bucketId: record.bucketId });
    const { count } = await tx.transaction.deleteMany({ where: { importId: record.id, bucketId: record.bucketId } });
    await tx.transactionImport.delete({ where: { id: record.id } });
    await recalculateBalances(tx, record.bucketId);
    await syncTransactionJournals(tx, record.bucketId);
    return count;
  }, { timeout: 60000 });
}
