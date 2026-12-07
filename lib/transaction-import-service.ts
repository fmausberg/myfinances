import "server-only";
import { createHash } from "node:crypto";
import type { Prisma } from "@/generated/prisma/client";
import { prisma } from "@/lib/prisma";
import { lockBucket, recalculateBalances } from "@/lib/balance-service";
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

export async function executeOwnedImport(ownerId: string, id: string, input: unknown) {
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

  const data: Prisma.TransactionCreateManyInput[] = [];
  for (const { line, values, row, externalId } of candidates) {
    if (existing.has(externalId)) {
      issues.push({ line, kind: "duplicate", message: "Bereits in diesem Bucket vorhanden.", values });
      continue;
    }
    data.push({
      bucketId: record.bucketId, importId: record.id, source: "FILE_IMPORT", externalId,
      amount: row.amount, occurredAt: row.occurredAt, valueDate: row.valueDate,
      counterpartyName: row.counterpartyName, description: row.description, reference: row.reference,
      importData: Object.fromEntries(keys.map((key, index) => [key, values[index] ?? ""])),
    });
  }
  issues.sort((a, b) => a.line - b.line);

  return prisma.$transaction(async (tx) => {
    await lockBucket(tx, record.bucketId);
    // Claiming the PENDING row first makes a double submit fail instead of importing twice.
    const claimed = await tx.transactionImport.updateMany({
      where: { id: record.id, ownerId, status: "PENDING" },
      data: { status: "COMPLETED", completedAt: new Date() },
    });
    if (claimed.count !== 1) throw new ImportError("Dieser Import wurde bereits ausgeführt.");
    let importedCount = 0;
    for (let index = 0; index < data.length; index += 1000) {
      // skipDuplicates covers rows another import inserted after our duplicate check.
      importedCount += (await tx.transaction.createMany({ data: data.slice(index, index + 1000), skipDuplicates: true })).count;
    }
    const duplicateCount = issues.filter((issue) => issue.kind === "duplicate").length + data.length - importedCount;
    const errorCount = issues.length - issues.filter((issue) => issue.kind === "duplicate").length;
    const stored: StoredMapping = { ...mapping, headers };
    // New bookings shift the difference of the next balance checkpoint after them.
    await recalculateBalances(tx, record.bucketId);
    return tx.transactionImport.update({
      where: { id: record.id },
      data: { mapping: stored, importedCount, duplicateCount, errorCount, issues },
      select: { id: true, importedCount: true, duplicateCount: true, errorCount: true },
    });
  }, { timeout: 60000 });
}

/** Deletes an import; for a completed one this also removes the transactions it created. */
export async function deleteOwnedImport(ownerId: string, id: string) {
  return prisma.$transaction(async (tx) => {
    const record = await tx.transactionImport.findFirst({ where: { id, ownerId }, select: { id: true, bucketId: true } });
    if (!record) throw new ImportError("Import nicht gefunden oder kein Zugriff.");
    await lockBucket(tx, record.bucketId);
    const { count } = await tx.transaction.deleteMany({ where: { importId: record.id, bucketId: record.bucketId } });
    await tx.transactionImport.delete({ where: { id: record.id } });
    await recalculateBalances(tx, record.bucketId);
    return count;
  }, { timeout: 60000 });
}
