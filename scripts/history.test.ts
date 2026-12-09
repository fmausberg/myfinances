import assert from "node:assert/strict";
import { test } from "node:test";
import { HISTORY_SIZE, historyKey, historyTitle, parseHistory, recordVisit, retitle, type HistoryEntry } from "../lib/navigation/history";
import { periodLabel } from "../lib/report-periods";

const entry = (key: string, at = 0): HistoryEntry => ({ key, href: key, title: key, at });

test("history: filters update an entry, identity parameters make a new one", () => {
  assert.equal(historyKey("/income-statement", new URLSearchParams("from=2026-01-01&to=2026-12-31")), "/income-statement");
  assert.equal(historyKey("/transactions", new URLSearchParams("bucket=PayPal&page=2")), "/transactions?bucket=PayPal");
  assert.equal(historyKey("/report-lines", new URLSearchParams("report=balance&account=a&partner=none&to=2026-08-31&back=%2Fx")),
    "/report-lines?report=balance&account=a&partner=none");
});

test("history: a visit moves to the top, every page once, at most ten", () => {
  let entries: HistoryEntry[] = [];
  for (let index = 0; index < 12; index++) entries = recordVisit(entries, entry(`/p${index}`, index));
  assert.equal(entries.length, HISTORY_SIZE);
  assert.equal(entries[0].key, "/p11");
  entries = recordVisit(entries, entry("/p5", 99));
  assert.deepEqual(entries.slice(0, 2).map((item) => item.key), ["/p5", "/p11"]);
  assert.equal(entries.filter((item) => item.key === "/p5").length, 1);
  assert.equal(retitle(entries, "/p5", "Buchungssatz #5")[0].title, "Buchungssatz #5");
});

test("history: titles and stored data", () => {
  assert.equal(historyTitle("Transaktion #12 · PayPal | My Finances", "/transactions/x"), "Transaktion #12 · PayPal");
  assert.equal(historyTitle("My Finances", "/"), "Mein Konto");
  assert.deepEqual(parseHistory("not json"), []);
  assert.deepEqual(parseHistory(JSON.stringify([entry("/a"), { key: "x", href: "https://evil.example", title: "x", at: 1 }])), [entry("/a")]);
});

test("period labels", () => {
  assert.equal(periodLabel("2026-01-01", "2026-12-31"), "2026");
  assert.equal(periodLabel("2025-01-01", "2026-12-31"), "2025 – 2026");
  assert.equal(periodLabel("2026-08-01", "2026-08-31"), "Aug. 2026");
  assert.equal(periodLabel("2026-01-01", "2026-03-31"), "Jan. 2026 – März 2026");
  assert.equal(periodLabel("2026-08-05", "2026-08-05"), "05.08.2026");
  assert.equal(periodLabel("2026-08-01", "2026-08-15"), "01.08.2026 – 15.08.2026");
});
