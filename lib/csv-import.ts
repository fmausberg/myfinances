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

/**
 * Optional second columns that refine a mapped field:
 * - counterpartyOutgoing: with it, `counterpartyName` is the payer column (used
 *   for incoming money) and this one the recipient column (used for outgoing).
 * - occurredAtTime / valueDateTime: a separate time-of-day column for the date.
 */
export const EXTRA_FIELDS = ["counterpartyOutgoing", "occurredAtTime", "valueDateTime"] as const;
export type ExtraField = (typeof EXTRA_FIELDS)[number];

export const EXTRA_LABELS: Record<ExtraField, string> = {
  counterpartyOutgoing: "Partnername bei Geldausgang (Empfänger)",
  occurredAtTime: "Uhrzeit zum Buchungsdatum",
  valueDateTime: "Uhrzeit zum Valutadatum",
};

/** The time column that belongs to each date field. */
export const TIME_FIELD = { occurredAt: "occurredAtTime", valueDate: "valueDateTime" } as const satisfies Record<"occurredAt" | "valueDate", ExtraField>;

/** Column indexes are zero-based positions in the header row; null = not mapped. */
export type CsvMapping = {
  delimiter: Delimiter;
  headerRow: number;
  dateFormat: DateFormat;
  decimalSeparator: DecimalSeparator;
  invertAmount: boolean;
  /** Keep a time of day found in the date fields (otherwise dates are midnight). */
  includeTime: boolean;
  columns: Record<MappedField, number | null>;
  extraColumns: Record<ExtraField, number | null>;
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

const DAY_MS = 24 * 60 * 60 * 1000;

/**
 * Parses a time of day such as "14:35", "14:35:12", "14:35:12.345", "9:05 Uhr"
 * or "2:35 PM" into milliseconds since midnight. A trailing zone ("Z", "+01:00")
 * is ignored: like dates, times are stored as the wall-clock time of the bank.
 */
export function parseTime(raw: string): number | null {
  const match = /^(\d{1,2})[:.](\d{2})(?:[:.](\d{2})(?:[.,](\d{1,3})\d*)?)?\s*(am|pm|uhr)?\s*(?:z|[+-]\d{2}:?\d{2})?$/i.exec(raw.trim());
  if (!match) return null;
  let hours = Number(match[1]);
  const minutes = Number(match[2]), seconds = Number(match[3] ?? 0), millis = Number((match[4] ?? "").padEnd(3, "0"));
  const suffix = match[5]?.toLowerCase();
  if (suffix === "am" || suffix === "pm") {
    if (hours < 1 || hours > 12) return null;
    hours = (hours % 12) + (suffix === "pm" ? 12 : 0);
  }
  if (hours > 23 || minutes > 59 || seconds > 59) return null;
  return ((hours * 60 + minutes) * 60 + seconds) * 1000 + millis;
}

/** Sets the time of day of a UTC-midnight date. */
export function withTimeOfDay(date: Date, millis: number) {
  return new Date(Math.floor(date.getTime() / DAY_MS) * DAY_MS + millis);
}

/** True if a date carries a time of day (anything but UTC midnight). */
export function hasTimeOfDay(date: Date) {
  return date.getTime() % DAY_MS !== 0;
}

/**
 * Parses a calendar date as UTC midnight. A time part after the date is ignored,
 * unless `withTime` is set: then it is kept (and must be a valid time).
 */
export function parseDate(raw: string, format: DateFormat, withTime = false): Date | null {
  const [, value = "", rest = ""] = /^(\S+?)(?:(?:T|\s+)(.*))?$/.exec(raw.trim()) ?? [];
  const { regex, order } = DATE_PATTERNS[format];
  const match = regex.exec(value);
  if (!match) return null;
  let year = Number(match[order[0]]);
  const month = Number(match[order[1]]);
  const day = Number(match[order[2]]);
  if (year < 100) year += 2000;
  const date = new Date(Date.UTC(year, month - 1, day));
  if (date.getUTCFullYear() !== year || date.getUTCMonth() !== month - 1 || date.getUTCDate() !== day) return null;
  if (!withTime || !rest.trim()) return date;
  const time = parseTime(rest);
  return time === null ? null : withTimeOfDay(date, time);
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

// Banks such as DKB export payer and recipient as two columns; a combined
// column ("Auftraggeber/Empfänger") matches both patterns and is not split.
const PAYER = /zahlungspflichtige|auftraggeber|absender|payer|sender/i;
const RECIPIENT = /empf(ä|ae)nger|beg(ü|ue)nstigter|payee|recipient/i;
const TIME = /^(uhrzeit|zeit|time|buchungs(zeit|uhrzeit)|transaktionszeit)$/i;
const HAS_TIME = /\d{1,2}:\d{2}/;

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
  const extraColumns: Record<ExtraField, number | null> = { counterpartyOutgoing: null, occurredAtTime: null, valueDateTime: null };
  const payer = headers.findIndex((header) => PAYER.test(header) && !RECIPIENT.test(header));
  const recipient = headers.findIndex((header) => RECIPIENT.test(header) && !PAYER.test(header));
  if (payer >= 0 && recipient >= 0) {
    columns.counterpartyName = payer;
    extraColumns.counterpartyOutgoing = recipient;
  }
  const time = headers.findIndex((header, i) => !used.has(i) && TIME.test(header.trim()));
  if (time >= 0) extraColumns.occurredAtTime = time;

  const dateColumn = columns.occurredAt ?? columns.valueDate;
  const dateSamples = dateColumn === null ? [] : data.map((row) => row[dateColumn] ?? "");
  return {
    delimiter,
    headerRow,
    invertAmount: false,
    includeTime: dateSamples.some((sample) => HAS_TIME.test(sample)),
    dateFormat: detectDateFormat(dateSamples),
    decimalSeparator: detectDecimalSeparator(columns.amount === null ? [] : data.map((row) => row[columns.amount!] ?? "")),
    columns,
    extraColumns,
  };
}

function readColumn(raw: unknown, width: number | undefined): number | null | undefined {
  const column = raw ?? null;
  if (column === null) return null;
  if (!Number.isInteger(column) || (column as number) < 0 || (width !== undefined && (column as number) >= width)) return undefined;
  return column as number;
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
  // Mappings stored before these options existed have neither: keep their behavior.
  if (value.includeTime !== undefined && typeof value.includeTime !== "boolean") return "Ungültige Uhrzeit-Option.";
  const rawColumns = value.columns;
  if (!rawColumns || typeof rawColumns !== "object") return "Ungültige Spaltenzuordnung.";
  // One file column may feed several fields (e.g. PayPal's single date as booking and value date).
  const columns = {} as Record<MappedField, number | null>;
  for (const field of MAPPED_FIELDS) {
    const column = readColumn((rawColumns as Record<string, unknown>)[field], width);
    if (column === undefined) return `Ungültige Spalte für „${FIELD_LABELS[field]}“.`;
    columns[field] = column;
  }
  const rawExtra = value.extraColumns ?? {};
  if (typeof rawExtra !== "object") return "Ungültige Spaltenzuordnung.";
  const extraColumns = {} as Record<ExtraField, number | null>;
  for (const field of EXTRA_FIELDS) {
    const column = readColumn((rawExtra as Record<string, unknown>)[field], width);
    if (column === undefined) return `Ungültige Spalte für „${EXTRA_LABELS[field]}“.`;
    extraColumns[field] = column;
  }
  // A second column only makes sense next to its main one.
  if (columns.counterpartyName === null) extraColumns.counterpartyOutgoing = null;
  if (columns.occurredAt === null) extraColumns.occurredAtTime = null;
  if (columns.valueDate === null) extraColumns.valueDateTime = null;
  if (columns.amount === null) return "Bitte ordne die Spalte für den Betrag zu.";
  if (columns.occurredAt === null && columns.valueDate === null) return "Bitte ordne mindestens Buchungsdatum oder Valutadatum zu.";
  return {
    delimiter: value.delimiter as Delimiter,
    headerRow: value.headerRow as number,
    dateFormat: value.dateFormat as DateFormat,
    decimalSeparator: value.decimalSeparator as DecimalSeparator,
    invertAmount: value.invertAmount as boolean,
    includeTime: value.includeTime === true,
    columns,
    extraColumns,
  };
}

function text(values: string[], column: number | null) {
  if (column === null) return null;
  const value = (values[column] ?? "").replace(/\s+/g, " ").trim();
  return value || null;
}

/**
 * With a recipient column, the partner of outgoing money is the recipient and of
 * incoming money the payer; if that cell is empty, the other one is used.
 */
function counterparty(values: string[], amount: string, payer: number | null, recipient: number | null) {
  if (recipient === null) return text(values, payer);
  const [first, second] = amount.startsWith("-") ? [recipient, payer] : [payer, recipient];
  return text(values, first) ?? text(values, second);
}

/** Maps one data row. `line` is the 1-based record number in the file. */
export function mapRow(values: string[], line: number, width: number, mapping: CsvMapping): RowResult {
  const fail = (error: string): RowResult => ({ line, values, ok: false, error });
  if (values.length !== width) return fail(`Erwartet ${width} Spalten, gefunden ${values.length}.`);
  const { columns, extraColumns } = mapping;
  const rawAmount = text(values, columns.amount);
  if (!rawAmount) return fail("Betrag fehlt.");
  let amount = parseAmount(rawAmount, mapping.decimalSeparator);
  if (amount === null) return fail(`Betrag „${rawAmount}“ ist keine gültige Zahl mit höchstens zwei Nachkommastellen.`);
  if (mapping.invertAmount) amount = negateAmount(amount);

  const dates: Partial<Record<"occurredAt" | "valueDate", Date | null>> = {};
  for (const field of ["occurredAt", "valueDate"] as const) {
    const raw = text(values, columns[field]);
    if (!raw) { dates[field] = null; continue; }
    let date = parseDate(raw, mapping.dateFormat, mapping.includeTime);
    if (!date) {
      return fail(parseDate(raw, mapping.dateFormat)
        ? `${FIELD_LABELS[field]} „${raw}“ enthält keine gültige Uhrzeit.`
        : `${FIELD_LABELS[field]} „${raw}“ passt nicht zum Format ${mapping.dateFormat}.`);
    }
    // A separate time column wins over a time inside the date field.
    const rawTime = text(values, extraColumns[TIME_FIELD[field]]);
    if (rawTime) {
      const time = parseTime(rawTime);
      if (time === null) return fail(`${EXTRA_LABELS[TIME_FIELD[field]]} „${rawTime}“ ist keine gültige Uhrzeit (z. B. 14:35).`);
      date = withTimeOfDay(date, time);
    }
    dates[field] = date;
  }
  const occurredAt = dates.occurredAt ?? dates.valueDate;
  if (!occurredAt) return fail("Buchungs- und Valutadatum fehlen.");

  return {
    line, values, ok: true,
    row: {
      amount, occurredAt,
      valueDate: dates.valueDate ?? null,
      counterpartyName: counterparty(values, amount, columns.counterpartyName, extraColumns.counterpartyOutgoing),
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
