export type Month = { key: string; days: string[] };
export type Year = { key: string; months: Month[] };

export const utc = (day: string) => new Date(day + "T00:00:00Z");
export const isoDay = (date: Date) => date.toISOString().slice(0, 10);
export const monthName = new Intl.DateTimeFormat("de-DE", { month: "short", timeZone: "UTC" });
export const fullDay = new Intl.DateTimeFormat("de-DE", { weekday: "short", day: "numeric", month: "long", year: "numeric", timeZone: "UTC" });
export const isWeekend = (day: string) => [0, 6].includes(utc(day).getUTCDay());

const shortMonth = new Intl.DateTimeFormat("de-DE", { month: "short", year: "numeric", timeZone: "UTC" });
const shortDate = new Intl.DateTimeFormat("de-DE", { day: "2-digit", month: "2-digit", year: "numeric", timeZone: "UTC" });
const lastOfMonth = (day: string) => isoDay(new Date(Date.UTC(Number(day.slice(0, 4)), Number(day.slice(5, 7)), 0)));

/** Short name of a range for titles: "2026", "Aug. 2026", "Jan. 2026 – März 2026" or "01.08.2026 – 15.08.2026". */
export function periodLabel(from: string, to: string) {
  const wholeMonths = from.endsWith("-01") && to === lastOfMonth(to);
  if (wholeMonths && from.slice(5) === "01-01" && to.slice(5) === "12-31") {
    return from.slice(0, 4) === to.slice(0, 4) ? from.slice(0, 4) : `${from.slice(0, 4)} – ${to.slice(0, 4)}`;
  }
  if (wholeMonths) {
    return from.slice(0, 7) === to.slice(0, 7) ? shortMonth.format(utc(from)) : `${shortMonth.format(utc(from))} – ${shortMonth.format(utc(to))}`;
  }
  return from === to ? shortDate.format(utc(from)) : `${shortDate.format(utc(from))} – ${shortDate.format(utc(to))}`;
}

/** Every day from from to to (YYYY-MM-DD), grouped into years and months. */
export function buildPeriods(from: string, to: string): Year[] {
  const years: Year[] = [];
  for (let date = utc(from); date <= utc(to); date = new Date(date.getTime() + 86400000)) {
    const day = isoDay(date);
    let year = years.at(-1);
    if (year?.key !== day.slice(0, 4)) years.push(year = { key: day.slice(0, 4), months: [] });
    let month = year.months.at(-1);
    if (month?.key !== day.slice(0, 7)) year.months.push(month = { key: day.slice(0, 7), days: [] });
    month.days.push(day);
  }
  return years;
}

/** Quick ranges for the report pages, relative to today. */
export function rangePresets() {
  const now = new Date();
  const year = now.getUTCFullYear();
  const month = now.getUTCMonth();
  return [
    { label: "Dieses Jahr", from: isoDay(new Date(Date.UTC(year, 0, 1))), to: isoDay(new Date(Date.UTC(year, 11, 31))) },
    { label: "Letztes Jahr", from: isoDay(new Date(Date.UTC(year - 1, 0, 1))), to: isoDay(new Date(Date.UTC(year - 1, 11, 31))) },
    { label: "Dieser Monat", from: isoDay(new Date(Date.UTC(year, month, 1))), to: isoDay(new Date(Date.UTC(year, month + 1, 0))) },
    { label: "Letzte 12 Monate", from: isoDay(new Date(Date.UTC(year, month - 11, 1))), to: isoDay(new Date(Date.UTC(year, month + 1, 0))) },
  ];
}
