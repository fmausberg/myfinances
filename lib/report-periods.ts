export type Month = { key: string; days: string[] };
export type Year = { key: string; months: Month[] };

export const utc = (day: string) => new Date(day + "T00:00:00Z");
export const isoDay = (date: Date) => date.toISOString().slice(0, 10);
export const monthName = new Intl.DateTimeFormat("de-DE", { month: "short", timeZone: "UTC" });
export const fullDay = new Intl.DateTimeFormat("de-DE", { weekday: "short", day: "numeric", month: "long", year: "numeric", timeZone: "UTC" });
export const isWeekend = (day: string) => [0, 6].includes(utc(day).getUTCDay());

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
