// Pure CSV parsing and mapping logic. Shared by the browser (live preview) and
// the server (actual import), so the preview always matches the result.

export const DELIMITERS = [";", ",", "\t", "|"] as const;
export type Delimiter = (typeof DELIMITERS)[number];

export const DATE_FORMATS = ["DD.MM.YYYY", "YYYY-MM-DD", "DD/MM/YYYY", "MM/DD/YYYY"] as const;
export type DateFormat = (typeof DATE_FORMATS)[number];

export const DECIMAL_SEPARATORS = [",", "."] as const;
export type DecimalSeparator = (typeof DECIMAL_SEPARATORS)[number];

export const MAPPED_FIELDS = ["amount", "occurredAt", "valueDate", "counterpartyName", "description", "reference", "externalId"] as const;
export type MappedField = (typeof MAPPED_FIELDS)[number];

export const FIELD_LABELS: Record<MappedField, string> = {
  amount: "Betrag",
  occurredAt: "Buchungsdatum",
  valueDate: "Valutadatum (Wertstellung)",
  counterpartyName: "Partnername (Auftraggeber/Empfänger)",
  description: "Verwendungszweck",
  reference: "Referenz",
  externalId: "Transaktions-ID der Bank",
};

/** Column indexes are zero-based positions in the header row; null = not mapped. */
export type CsvMapping = {
  delimiter: Delimiter;
  headerRow: number;
  dateFormat: DateFormat;
  decimalSeparator: DecimalSeparator;
  invertAmount: boolean;
  columns: Record<MappedField, number | null>;
};

export type MappedRow = {
  amount: string;
  occurredAt: Date;
  valueDate: Date | null;
  counterpartyName: string | null;
  description: string | null;
  reference: string | null;
  externalId: string | null;
};

export type RowResult =
  | { line: number; values: string[]; ok: true; row: MappedRow }
  | { line: number; values: string[]; ok: false; error: string };

export type ImportIssue = {
  line: number;
  kind: "error" | "duplicate";
  message: string;
  values: string[];
};

export const MAX_FILE_BYTES = 5 * 1024 * 1024;

/** RFC 4180 parser: quoted fields, escaped quotes, newlines inside quotes, CRLF/LF/CR. */
export function parseCsv(text: string, delimiter: string): string[][] {
  const rows: string[][] = [];
  let row: string[] = [];
  let field = "";
  let quoted = false;
  let i = text.charCodeAt(0) === 0xfeff ? 1 : 0;
  for (; i < text.length; i++) {
    const char = text[i];
    if (quoted) {
      if (char === '"') {
        if (text[i + 1] === '"') { field += '"'; i++; } else quoted = false;
      } else field += char;
    } else if (char === '"' && field.trim() === "") {
      field = "";
      quoted = true;
    } else if (char === delimiter) {
      row.push(field);
      field = "";
    } else if (char === "\n" || char === "\r") {
      if (char === "\r" && text[i + 1] === "\n") i++;
      row.push(field);
      rows.push(row);
      row = [];
      field = "";
    } else field += char;
  }
  if (field !== "" || row.length > 0) {
    row.push(field);
    rows.push(row);
  }
  return rows;
}

function modalWidth(rows: string[][]) {
  const counts = new Map<number, number>();
  for (const row of rows) if (row.length > 1) counts.set(row.length, (counts.get(row.length) ?? 0) + 1);
  let width = 0, frequency = 0;
  for (const [length, count] of counts) {
    if (count > frequency || (count === frequency && length > width)) { width = length; frequency = count; }
  }
  return { width, frequency };
}

/** Picks the delimiter that yields the most rows with the same (>1) column count. */
export function detectDelimiter(text: string): Delimiter {
  const sample = text.split(/\r\n|\n|\r/).slice(0, 50).join("\n");
  let best: Delimiter = ";";
  let bestScore = -1;
  for (const delimiter of DELIMITERS) {
    const { width, frequency } = modalWidth(parseCsv(sample, delimiter));
    const score = width > 1 ? frequency * 1000 + width : 0;
    if (score > bestScore) { best = delimiter; bestScore = score; }
  }
  return best;
}

/**
 * Many German banks put account metadata above the real table. The header is
 * the first row that has the table's typical column count.
 */
export function detectHeaderRow(rows: string[][]): number {
  const { width } = modalWidth(rows);
  const index = rows.findIndex((row) => row.length === width && row.some((cell) => cell.trim()));
  return index < 0 ? 0 : index;
}

export function isBlankRow(row: string[]) {
  return row.every((cell) => cell.trim() === "");
}

export function columnLabel(headers: string[], index: number) {
  const name = headers[index]?.trim();
  return name || `Spalte ${index + 1}`;
}

/** Returns a normalized decimal string such as "-1234.56", or null if invalid. */
export function parseAmount(raw: string, decimalSeparator: DecimalSeparator): string | null {
  let value = raw.replace(/[\s  ']/g, "").replace(/EUR|USD|CHF|GBP|[€$£]/gi, "");
  if (!value) return null;
  let negative = false;
  if (/^\(.*\)$/.test(value)) { negative = true; value = value.slice(1, -1); }
  if (/^[+-]/.test(value)) { negative = value[0] === "-"; value = value.slice(1); }
  else if (/[+-]$/.test(value)) { negative = value.endsWith("-"); value = value.slice(0, -1); }
  const thousands = decimalSeparator === "," ? "." : ",";
  if (value.includes(thousands)) {
    // Only accept proper 3-digit groups, so "12.50" with a comma separator is an
    // error instead of silently becoming 1250.
    const [integerPart] = value.split(decimalSeparator);
    if (!new RegExp(`^\\d{1,3}(\\${thousands}\\d{3})+$`).test(integerPart)) return null;
    value = value.split(thousands).join("");
  }
  if (decimalSeparator === ",") value = value.replace(",", ".");
  const match = /^(\d{1,17})(?:\.(\d+))?$/.exec(value);
  if (!match) return null;
  const decimals = (match[2] ?? "").replace(/0+$/, "");
  if (decimals.length > 2) return null;
  const integer = match[1].replace(/^0+(?=\d)/, "");
  const normalized = integer + "." + decimals.padEnd(2, "0");
  return negative && /[1-9]/.test(normalized) ? "-" + normalized : normalized;
}

export function negateAmount(amount: string) {
  if (amount.startsWith("-")) return amount.slice(1);
  return /[1-9]/.test(amount) ? "-" + amount : amount;
}

const DATE_PATTERNS: Record<DateFormat, { regex: RegExp; order: [number, number, number] }> = {
  // order = capture group index of [year, month, day]
  "DD.MM.YYYY": { regex: /^(\d{1,2})\.(\d{1,2})\.(\d{2}|\d{4})$/, order: [3, 2, 1] },
  "YYYY-MM-DD": { regex: /^(\d{4})-(\d{1,2})-(\d{1,2})$/, order: [1, 2, 3] },
  "DD/MM/YYYY": { regex: /^(\d{1,2})\/(\d{1,2})\/(\d{2}|\d{4})$/, order: [3, 2, 1] },
  "MM/DD/YYYY": { regex: /^(\d{1,2})\/(\d{1,2})\/(\d{2}|\d{4})$/, order: [3, 1, 2] },
};

/** Parses a calendar date (a time part is ignored) as UTC midnight. */
export function parseDate(raw: string, format: DateFormat): Date | null {
  const value = raw.trim().split(/[T\s]/)[0];
  const { regex, order } = DATE_PATTERNS[format];
  const match = regex.exec(value);
  if (!match) return null;
  let year = Number(match[order[0]]);
  const month = Number(match[order[1]]);
  const day = Number(match[order[2]]);
  if (year < 100) year += 2000;
  const date = new Date(Date.UTC(year, month - 1, day));
  if (date.getUTCFullYear() !== year || date.getUTCMonth() !== month - 1 || date.getUTCDate() !== day) return null;
  return date;
}

export function detectDateFormat(samples: string[]): DateFormat {
  const values = samples.map((value) => value.trim()).filter(Boolean);
  return DATE_FORMATS.find((format) => values.length > 0 && values.every((value) => parseDate(value, format))) ?? "DD.MM.YYYY";
}

export function detectDecimalSeparator(samples: string[]): DecimalSeparator {
  let comma = 0, dot = 0;
  for (const sample of samples) {
    const match = /([.,])\d{1,2}\s*-?\s*(?:€|EUR)?\s*$/i.exec(sample.trim());
    if (match?.[1] === ",") comma++;
    else if (match?.[1] === ".") dot++;
  }
  return dot > comma ? "." : ",";
}

const SUGGESTIONS: Record<MappedField, RegExp> = {
  amount: /^(betrag|amount|umsatz|wert|betrag \(€\)|betrag \(eur\)|betrag eur)$|betrag/i,
  occurredAt: /buchungs(datum|tag)|^buchung$|booking ?date|^datum$|^date$/i,
  valueDate: /valuta|wertstellung|value ?date/i,
  counterpartyName: /beg(ü|ue)nstigter|auftraggeber|empf(ä|ae)nger|zahlungspflichtige|zahlungsbeteiligte|gegenkonto.?name|counterparty|^name$|partner/i,
  description: /verwendungszweck|beschreibung|description|purpose|memo|buchungstext/i,
  reference: /kundenreferenz|end.?to.?end|^referenz$|^reference$/i,
  externalId: /^(transaktions.?id|transaction.?id|umsatz.?id|buchungs.?id|id)$/i,
};

/** Suggests a mapping from header names and sample data. */
export function suggestMapping(rows: string[][], headerRow: number, delimiter: Delimiter): CsvMapping {
  const headers = rows[headerRow] ?? [];
  const data = rows.slice(headerRow + 1).filter((row) => !isBlankRow(row)).slice(0, 50);
  const used = new Set<number>();
  const columns = {} as Record<MappedField, number | null>;
  for (const field of MAPPED_FIELDS) {
    const index = headers.findIndex((header, i) => !used.has(i) && SUGGESTIONS[field].test(header.trim()));
    columns[field] = index < 0 ? null : index;
    if (index >= 0) used.add(index);
  }
  const dateColumn = columns.occurredAt ?? columns.valueDate;
  return {
    delimiter,
    headerRow,
    invertAmount: false,
    dateFormat: detectDateFormat(dateColumn === null ? [] : data.map((row) => row[dateColumn] ?? "")),
    decimalSeparator: detectDecimalSeparator(columns.amount === null ? [] : data.map((row) => row[columns.amount!] ?? "")),
    columns,
  };
}

/** Validates an untrusted mapping (e.g. from a client) against the header width. */
export function validateMapping(input: unknown, width?: number): CsvMapping | string {
  if (!input || typeof input !== "object") return "Ungültige Zuordnung.";
  const value = input as Record<string, unknown>;
  if (!DELIMITERS.includes(value.delimiter as Delimiter)) return "Ungültiges Trennzeichen.";
  if (!DATE_FORMATS.includes(value.dateFormat as DateFormat)) return "Ungültiges Datumsformat.";
  if (!DECIMAL_SEPARATORS.includes(value.decimalSeparator as DecimalSeparator)) return "Ungültiges Dezimaltrennzeichen.";
  if (!Number.isInteger(value.headerRow) || (value.headerRow as number) < 0) return "Ungültige Kopfzeile.";
  if (typeof value.invertAmount !== "boolean") return "Ungültige Vorzeichen-Option.";
  const rawColumns = value.columns;
  if (!rawColumns || typeof rawColumns !== "object") return "Ungültige Spaltenzuordnung.";
  // One file column may feed several fields (e.g. PayPal's single date as booking and value date).
  const columns = {} as Record<MappedField, number | null>;
  for (const field of MAPPED_FIELDS) {
    const column = (rawColumns as Record<string, unknown>)[field] ?? null;
    if (column !== null && (!Number.isInteger(column) || (column as number) < 0 || (width !== undefined && (column as number) >= width))) {
      return `Ungültige Spalte für „${FIELD_LABELS[field]}“.`;
    }
    columns[field] = column as number | null;
  }
  if (columns.amount === null) return "Bitte ordne die Spalte für den Betrag zu.";
  if (columns.occurredAt === null && columns.valueDate === null) return "Bitte ordne mindestens Buchungsdatum oder Valutadatum zu.";
  return {
    delimiter: value.delimiter as Delimiter,
    headerRow: value.headerRow as number,
    dateFormat: value.dateFormat as DateFormat,
    decimalSeparator: value.decimalSeparator as DecimalSeparator,
    invertAmount: value.invertAmount as boolean,
    columns,
  };
}

function text(values: string[], column: number | null) {
  if (column === null) return null;
  const value = (values[column] ?? "").replace(/\s+/g, " ").trim();
  return value || null;
}

/** Maps one data row. `line` is the 1-based record number in the file. */
export function mapRow(values: string[], line: number, width: number, mapping: CsvMapping): RowResult {
  const fail = (error: string): RowResult => ({ line, values, ok: false, error });
  if (values.length !== width) return fail(`Erwartet ${width} Spalten, gefunden ${values.length}.`);
  const { columns } = mapping;
  const rawAmount = text(values, columns.amount);
  if (!rawAmount) return fail("Betrag fehlt.");
  let amount = parseAmount(rawAmount, mapping.decimalSeparator);
  if (amount === null) return fail(`Betrag „${rawAmount}“ ist keine gültige Zahl mit höchstens zwei Nachkommastellen.`);
  if (mapping.invertAmount) amount = negateAmount(amount);

  const dates: Partial<Record<"occurredAt" | "valueDate", Date | null>> = {};
  for (const field of ["occurredAt", "valueDate"] as const) {
    const raw = text(values, columns[field]);
    if (!raw) { dates[field] = null; continue; }
    const date = parseDate(raw, mapping.dateFormat);
    if (!date) return fail(`${FIELD_LABELS[field]} „${raw}“ passt nicht zum Format ${mapping.dateFormat}.`);
    dates[field] = date;
  }
  const occurredAt = dates.occurredAt ?? dates.valueDate;
  if (!occurredAt) return fail("Buchungs- und Valutadatum fehlen.");

  return {
    line, values, ok: true,
    row: {
      amount, occurredAt,
      valueDate: dates.valueDate ?? null,
      counterpartyName: text(values, columns.counterpartyName),
      description: text(values, columns.description),
      reference: text(values, columns.reference),
      externalId: text(values, columns.externalId),
    },
  };
}

/** Maps all data rows below the header; blank rows are skipped silently. */
export function mapRows(rows: string[][], mapping: CsvMapping, limit = Infinity): RowResult[] {
  const width = rows[mapping.headerRow]?.length ?? 0;
  const results: RowResult[] = [];
  for (let index = mapping.headerRow + 1; index < rows.length && results.length < limit; index++) {
    if (isBlankRow(rows[index])) continue;
    results.push(mapRow(rows[index], index + 1, width, mapping));
  }
  return results;
}
