export type ReportKind = "income" | "balance";
/** partner value for lines without a partner (neither on the line nor as counterparty of the transaction). */
export const NO_PARTNER_PARAM = "none";

/**
 * Link to the journal lines behind one report cell: account (id, with its sub-accounts) or types,
 * partner (id, null for "without partner", undefined for all), from (optional) and to (inclusive days)
 * and project (with sub-projects).
 */
export function reportLinesHref(params: {
  report: ReportKind; account?: string; types?: readonly string[]; partner?: string | null;
  from: string | null; to: string; project: string | null;
  /** The report URL to return to. */
  back?: string;
}) {
  const query = new URLSearchParams({ report: params.report });
  if (params.account) query.set("account", params.account);
  if (params.types) query.set("types", params.types.join(","));
  if (params.partner !== undefined) query.set("partner", params.partner ?? NO_PARTNER_PARAM);
  if (params.from) query.set("from", params.from);
  query.set("to", params.to);
  if (params.project) query.set("project", params.project);
  if (params.back) query.set("back", params.back);
  return `/report-lines?${query}`;
}
