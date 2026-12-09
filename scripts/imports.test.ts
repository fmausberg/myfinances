import "dotenv/config";
import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { test } from "node:test";
import { prisma } from "../lib/prisma";
import {
  detectDelimiter, detectHeaderRow, mapRows, parseAmount, parseCsv, parseDate, parseTime, suggestMapping, validateMapping,
  type CsvMapping, type ImportIssue,
} from "../lib/csv-import";
import { createOwnedImport, decodeFile, deleteOwnedImport, executeOwnedImport } from "../lib/transaction-import-service";

// Typical German bank export: metadata block, semicolons, quoted fields, comma decimals.
const SPARKASSE_LIKE = [
  '"Kontonummer:";"DE00 1234";',
  '"Zeitraum:";"01.11.2026 - 30.11.2026";',
  "",
  '"Buchungstag";"Valutadatum";"Beguenstigter/Zahlungspflichtiger";"Verwendungszweck";"Betrag";"Transaktions-ID"',
  '"03.11.2026";"03.11.2026";"REWE Markt";"Einkauf ""Wocheneinkauf""";"-54,30";"T1"',
  '"05.11.2026";"05.11.2026";"Arbeitgeber GmbH";"Gehalt\nNovember";"3.250,00";"T2"',
  '"07.11.2026";"07.11.2026";"Kaputt";"Ungültiger Betrag";"abc";"T3"',
  '"31.11.2026";"31.11.2026";"Kaputt";"Ungültiges Datum";"-1,00";"T4"',
  '"08.11.2026";"08.11.2026";"REWE Markt";"Doppelt in Datei";"-54,30";"T1"',
  "",
].join("\r\n");

// DKB export: payer and recipient in separate columns.
const DKB_LIKE = [
  '"Girokonto";"DE00 1234"',
  '"Zeitraum:";"01.01.2026 - 09.12.2026"',
  '""',
  '"Buchungsdatum";"Wertstellung";"Status";"Zahlungspflichtige*r";"Zahlungsempfänger*in";"Verwendungszweck";"Umsatztyp";"IBAN";"Betrag (€)";"Gläubiger-ID";"Mandatsreferenz";"Kundenreferenz"',
  '"03.12.26";"03.12.26";"Gebucht";"Diane Drawe";"Felix Mausberg";"Miete";"Eingang";"DE00";"1.170";"";"";"R1"',
  '"02.12.26";"02.12.26";"Gebucht";"Felix Mausberg";"WEG GARTENSTRASSE 33A";"Hausgeld";"Ausgang";"DE01";"-310";"";"";""',
  '"01.12.26";"30.11.26";"Gebucht";"DKB AG";"DKB AG";"Abrechnung";"Eingang";"1307";"0";"";"";""',
  '"30.11.26";"30.11.26";"Gebucht";"Felix Mausberg";"";"Ohne Empfänger";"Ausgang";"DE02";"-5";"";"";""',
].join("\n");

test("CSV parsing and value normalization", async (t) => {
  await t.test("parses quotes, escaped quotes, embedded newlines and CRLF", () => {
    const rows = parseCsv('a;"b;c";"d ""e"""\r\n"x\ny";2;3', ";");
    assert.deepEqual(rows, [["a", "b;c", 'd "e"'], ["x\ny", "2", "3"]]);
  });
  await t.test("detects delimiter and header row below a metadata block", () => {
    assert.equal(detectDelimiter(SPARKASSE_LIKE), ";");
    assert.equal(detectDelimiter("Date,Amount,Name\n2026-01-01,1.00,A\n2026-01-02,2.00,B"), ",");
    assert.equal(detectHeaderRow(parseCsv(SPARKASSE_LIKE, ";")), 3);
  });
  await t.test("amounts", () => {
    assert.equal(parseAmount("-1.234,56", ","), "-1234.56");
    assert.equal(parseAmount("1.234,5 €", ","), "1234.50");
    assert.equal(parseAmount("12,30-", ","), "-12.30");
    assert.equal(parseAmount("+0,00", ","), "0.00");
    assert.equal(parseAmount("(45.10)", "."), "-45.10");
    assert.equal(parseAmount("1,234,567.89", "."), "1234567.89");
    assert.equal(parseAmount("EUR -7", ","), "-7.00");
    assert.equal(parseAmount("12.50", ","), null, "dot decimals with comma setting must not become 1250");
    assert.equal(parseAmount("1,005", ","), null, "three decimals are rejected");
    assert.equal(parseAmount("1,500", ","), "1.50");
    assert.equal(parseAmount("abc", ","), null);
    assert.equal(parseAmount("", ","), null);
  });
  await t.test("dates", () => {
    assert.equal(parseDate("03.11.2026", "DD.MM.YYYY")?.toISOString(), "2026-11-03T00:00:00.000Z");
    assert.equal(parseDate("3.1.26", "DD.MM.YYYY")?.toISOString(), "2026-01-03T00:00:00.000Z");
    assert.equal(parseDate("2026-11-03T10:15:00", "YYYY-MM-DD")?.toISOString(), "2026-11-03T00:00:00.000Z");
    assert.equal(parseDate("11/03/2026", "MM/DD/YYYY")?.toISOString(), "2026-11-03T00:00:00.000Z");
    assert.equal(parseDate("31.11.2026", "DD.MM.YYYY"), null);
    assert.equal(parseDate("2026-11-03", "DD.MM.YYYY"), null);
  });
  await t.test("decodes Windows-1252 umlauts and strips UTF-8 BOM", () => {
    assert.deepEqual(decodeFile(new Uint8Array([0x47, 0x72, 0xfc, 0xdf, 0x65])), { text: "Grüße", encoding: "Windows-1252" });
    assert.equal(decodeFile(new Uint8Array([0xef, 0xbb, 0xbf, 0x41])).text, "A");
  });
  await t.test("suggests mapping and maps rows", () => {
    const rows = parseCsv(SPARKASSE_LIKE, ";");
    const mapping = suggestMapping(rows, 3, ";");
    assert.deepEqual(mapping.columns, { amount: 4, occurredAt: 0, valueDate: 1, counterpartyName: 2, description: 3, reference: null, externalId: 5 });
    assert.equal(mapping.dateFormat, "DD.MM.YYYY");
    assert.equal(mapping.decimalSeparator, ",");
    const results = mapRows(rows, mapping);
    assert.equal(results.length, 5);
    assert.deepEqual(results.map((result) => result.ok), [true, true, false, false, true]);
    assert(results[0].ok && results[0].row.description === 'Einkauf "Wocheneinkauf"' && results[0].row.amount === "-54.30");
    assert(results[1].ok && results[1].row.description === "Gehalt November", "whitespace is normalized");
    assert.equal(results[2].line, 7);
  });
  await t.test("rejects incomplete or malicious mappings", () => {
    const base: CsvMapping = { delimiter: ";", headerRow: 0, dateFormat: "DD.MM.YYYY", decimalSeparator: ",", invertAmount: false, includeTime: false,
      columns: { amount: 0, occurredAt: 1, valueDate: null, counterpartyName: null, description: null, reference: null, externalId: null },
      extraColumns: { counterpartyOutgoing: null, occurredAtTime: null, valueDateTime: null } };
    assert.equal(typeof validateMapping(base, 3), "object");
    assert.equal(typeof validateMapping({ ...base, columns: { ...base.columns, amount: null } }, 3), "string");
    assert.equal(typeof validateMapping({ ...base, columns: { ...base.columns, occurredAt: null } }, 3), "string");
    const shared = validateMapping({ ...base, columns: { ...base.columns, valueDate: 1, description: 2, reference: 2 } }, 3);
    assert.equal(typeof shared, "object", "one column may feed several fields");
    const paypal = "Datum;Hinweis;Brutto\n03.11.2026;Spotify Abo;-9,99\n";
    const paypalMapping: CsvMapping = { ...base, columns: { amount: 2, occurredAt: 0, valueDate: 0, counterpartyName: null, description: 1, reference: 1, externalId: null } };
    const [paypalRow] = mapRows(parseCsv(paypal, ";"), paypalMapping);
    assert(paypalRow.ok);
    assert.equal(paypalRow.row.valueDate?.toISOString(), paypalRow.row.occurredAt.toISOString());
    assert.equal(paypalRow.row.description, "Spotify Abo");
    assert.equal(paypalRow.row.reference, "Spotify Abo");
    assert.equal(typeof validateMapping({ ...base, columns: { ...base.columns, description: 9 } }, 3), "string");
    assert.equal(typeof validateMapping({ ...base, delimiter: "x" }, 3), "string");
    const valueDateOnly = validateMapping({ ...base, columns: { ...base.columns, occurredAt: null, valueDate: 1 } }, 3);
    assert.equal(typeof valueDateOnly, "object");
    const legacy: Record<string, unknown> = { ...base };
    delete legacy.includeTime;
    delete legacy.extraColumns;
    const upgraded = validateMapping(legacy, 3);
    assert(typeof upgraded === "object", "mappings stored before the extra columns stay valid");
    assert.equal(upgraded.includeTime, false);
    assert.deepEqual(upgraded.extraColumns, base.extraColumns);
    assert.equal(typeof validateMapping({ ...base, extraColumns: { ...base.extraColumns, occurredAtTime: 9 } }, 3), "string");
  });
  await t.test("times", () => {
    assert.equal(parseTime("14:35"), (14 * 60 + 35) * 60_000);
    assert.equal(parseTime("9:05:07 Uhr"), ((9 * 60 + 5) * 60 + 7) * 1000);
    assert.equal(parseTime("12:00 AM"), 0);
    assert.equal(parseTime("2:30 PM"), (14 * 60 + 30) * 60_000);
    assert.equal(parseTime("10:15:00.250Z"), ((10 * 60 + 15) * 60) * 1000 + 250);
    assert.equal(parseTime("24:00"), null);
    assert.equal(parseTime("abc"), null);
    assert.equal(parseDate("2026-11-03T10:15:00", "YYYY-MM-DD", true)?.toISOString(), "2026-11-03T10:15:00.000Z");
    assert.equal(parseDate("03.11.2026 14:35", "DD.MM.YYYY", true)?.toISOString(), "2026-11-03T14:35:00.000Z");
    assert.equal(parseDate("03.11.2026", "DD.MM.YYYY", true)?.toISOString(), "2026-11-03T00:00:00.000Z");
    assert.equal(parseDate("03.11.2026 kaputt", "DD.MM.YYYY", true), null);
  });
  await t.test("splits payer and recipient columns by direction (DKB)", () => {
    const rows = parseCsv(DKB_LIKE, ";");
    const mapping = suggestMapping(rows, detectHeaderRow(rows), ";");
    assert.equal(mapping.columns.counterpartyName, 3, "payer column");
    assert.equal(mapping.extraColumns.counterpartyOutgoing, 4, "recipient column");
    assert.equal(mapping.columns.occurredAt, 0);
    assert.equal(mapping.columns.valueDate, 1);
    const names = mapRows(rows, mapping).map((result) => result.ok ? result.row.counterpartyName : result.error);
    assert.deepEqual(names, ["Diane Drawe", "WEG GARTENSTRASSE 33A", "DKB AG", "Felix Mausberg"]);
    const single = suggestMapping(parseCsv(SPARKASSE_LIKE, ";"), 3, ";");
    assert.equal(single.extraColumns.counterpartyOutgoing, null, "a combined column is not split");
  });
  await t.test("takes the time of day from the date field or a separate column", () => {
    const csv = "Datum;Uhrzeit;Betrag\n03.11.2026 08:00;14:35;-1,00\n04.11.2026 09:10;;-2,00\n";
    const rows = parseCsv(csv, ";");
    const mapping = suggestMapping(rows, 0, ";");
    assert.equal(mapping.includeTime, true, "detected from the samples");
    assert.equal(mapping.extraColumns.occurredAtTime, 1);
    const dates = mapRows(rows, mapping).map((result) => result.ok && result.row.occurredAt.toISOString());
    assert.deepEqual(dates, ["2026-11-03T14:35:00.000Z", "2026-11-04T09:10:00.000Z"]);
    const dayOnly = mapRows(rows, { ...mapping, includeTime: false, extraColumns: { ...mapping.extraColumns, occurredAtTime: null } });
    assert.deepEqual(dayOnly.map((result) => result.ok && result.row.occurredAt.toISOString()), ["2026-11-03T00:00:00.000Z", "2026-11-04T00:00:00.000Z"]);
    const [bad] = mapRows(parseCsv("Datum;Uhrzeit;Betrag\n03.11.2026;25:00;1,00\n", ";"), mapping);
    assert(!bad.ok && /Uhrzeit/.test(bad.error));
  });
});

function upload(bucketId: string, content: string | Uint8Array<ArrayBuffer>, name = "umsaetze.csv") {
  const form = new FormData();
  form.set("bucketId", bucketId);
  form.set("file", new File([content], name, { type: "text/csv" }));
  return form;
}

test("Import lifecycle: upload, execute, duplicates, errors, ownership and undo", async (t) => {
  const suffix = randomUUID();
  const userIds: string[] = [];
  try {
    const owner = await prisma.user.create({ data: { name: "Import test", email: `import-${suffix}@example.com` } });
    const stranger = await prisma.user.create({ data: { name: "Other", email: `import-other-${suffix}@example.com` } });
    userIds.push(owner.id, stranger.id);
    const account = await prisma.bookingAccount.create({ data: { name: "Giro", ownerId: owner.id, type: "LIQUID_ASSETS" } });
    const bucket = await prisma.bucket.create({ data: { name: "Giro", ownerId: owner.id, bookingAccountId: account.id } });
    const rows = parseCsv(SPARKASSE_LIKE, ";");
    const mapping = suggestMapping(rows, detectHeaderRow(rows), ";");

    await t.test("upload is validated and owned", async () => {
      await assert.rejects(createOwnedImport(stranger.id, upload(bucket.id, SPARKASSE_LIKE)), /Bucket nicht gefunden/);
      await assert.rejects(createOwnedImport(owner.id, upload(bucket.id, SPARKASSE_LIKE, "umsaetze.xlsx")), /\.csv/);
      await assert.rejects(createOwnedImport(owner.id, upload(bucket.id, new Uint8Array([0x50, 0x4b, 0, 3]))), /keine Textdatei/);
      await assert.rejects(createOwnedImport(owner.id, upload(bucket.id, "nur eine spalte\nzeile")), /keine Tabelle/);
    });

    const first = await createOwnedImport(owner.id, upload(bucket.id, SPARKASSE_LIKE));
    await t.test("execution imports valid rows and reports errors and in-file duplicates", async () => {
      await assert.rejects(executeOwnedImport(stranger.id, first.id, mapping), /nicht gefunden/);
      const result = await executeOwnedImport(owner.id, first.id, mapping);
      assert.deepEqual([result.importedCount, result.duplicateCount, result.errorCount], [2, 1, 2]);
      const record = await prisma.transactionImport.findUniqueOrThrow({ where: { id: first.id } });
      assert.equal(record.status, "COMPLETED");
      const issues = record.issues as ImportIssue[];
      assert.deepEqual(issues.map((issue) => [issue.line, issue.kind]), [[7, "error"], [8, "error"], [9, "duplicate"]]);
      const transactions = await prisma.transaction.findMany({ where: { importId: first.id }, orderBy: { occurredAt: "asc" } });
      assert.equal(transactions[0].amount.toString(), "-54.3");
      assert.equal(transactions[0].externalId, "T1");
      assert.equal(transactions[0].source, "FILE_IMPORT");
      assert.equal((transactions[1].importData as Record<string, string>)["Betrag"], "3.250,00");
      await assert.rejects(executeOwnedImport(owner.id, first.id, mapping), /bereits ausgeführt/);
    });

    await t.test("re-importing the same file skips every existing transaction", async () => {
      const second = await createOwnedImport(owner.id, upload(bucket.id, SPARKASSE_LIKE));
      const result = await executeOwnedImport(owner.id, second.id, mapping);
      assert.deepEqual([result.importedCount, result.duplicateCount, result.errorCount], [0, 3, 2]);
    });

    await t.test("without a bank ID, fingerprints detect overlaps but keep identical bookings apart", async () => {
      const csv = "Datum,Betrag,Text\n2026-11-01,-2.50,Kaffee\n2026-11-01,-2.50,Kaffee\n2026-11-02,-3.00,Brot\n";
      const noIdMapping = suggestMapping(parseCsv(csv, ","), 0, ",");
      assert.equal(noIdMapping.columns.externalId, null);
      const a = await createOwnedImport(owner.id, upload(bucket.id, csv));
      assert.equal((await executeOwnedImport(owner.id, a.id, noIdMapping)).importedCount, 3);
      const overlap = csv + "2026-11-01,-2.50,Kaffee\n2026-11-03,-1.00,Wasser\n";
      const b = await createOwnedImport(owner.id, upload(bucket.id, overlap));
      const result = await executeOwnedImport(owner.id, b.id, noIdMapping);
      assert.deepEqual([result.importedCount, result.duplicateCount], [2, 3], "third coffee and water are new");
    });

    await t.test("concurrent executions import only once", async () => {
      const csv = "Datum;Betrag\n01.12.2026;1,00\n02.12.2026;2,00\n";
      const concurrentMapping = suggestMapping(parseCsv(csv, ";"), 0, ";");
      const record = await createOwnedImport(owner.id, upload(bucket.id, csv));
      const outcomes = await Promise.allSettled([1, 2, 3].map(() => executeOwnedImport(owner.id, record.id, concurrentMapping)));
      assert.equal(outcomes.filter((outcome) => outcome.status === "fulfilled").length, 1);
      assert.equal(await prisma.transaction.count({ where: { importId: record.id } }), 2);
    });

    await t.test("undo deletes the import and only its own transactions", async () => {
      const before = await prisma.transaction.count({ where: { bucketId: bucket.id } });
      await assert.rejects(deleteOwnedImport(stranger.id, first.id));
      assert.equal(await deleteOwnedImport(owner.id, first.id), 2);
      assert.equal(await prisma.transaction.count({ where: { bucketId: bucket.id } }), before - 2);
      assert.equal(await prisma.transactionImport.count({ where: { id: first.id } }), 0);
    });
  } finally {
    const buckets = await prisma.bucket.findMany({ where: { ownerId: { in: userIds } }, select: { id: true, bookingAccountId: true } });
    await prisma.transaction.deleteMany({ where: { bucketId: { in: buckets.map((item) => item.id) } } });
    await prisma.transactionImport.deleteMany({ where: { ownerId: { in: userIds } } });
    await prisma.bucket.deleteMany({ where: { ownerId: { in: userIds } } });
    await prisma.bookingAccount.deleteMany({ where: { ownerId: { in: userIds } } });
    await prisma.user.deleteMany({ where: { id: { in: userIds } } });
    await prisma.$disconnect();
  }
});
