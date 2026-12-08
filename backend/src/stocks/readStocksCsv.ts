import type { BigIntStats } from "node:fs";
import { readFile, stat } from "node:fs/promises";
import { CsvError, parse } from "csv-parse/sync";
import { MAX_WB_STOCK_AMOUNT } from "../wb/stockLimits.ts";

const CSV_QUIET_PERIOD_MS = 1_000n;

export type Stock = { barcode: string; amount: number };
export type RowIssue = {
  line: number;
  barcode?: string;
  code: "column-count" | "missing-barcode" | "missing-amount" | "invalid-amount" | "conflicting-amounts";
};

export type StocksCsv =
  | { state: "missing" }
  | { state: "changing" }
  | { state: "empty"; reason: "no-content" | "header-only" }
  | { state: "error"; reason: "read" | "encoding" | "syntax" | "header"; line?: number }
  | { state: "ready"; rowsRead: number; stocks: Stock[]; issues: RowIssue[] };

type CsvRow = { record: string[]; line: number };
type CsvSnapshot = Exclude<StocksCsv, { state: "ready" }> |
  (Extract<StocksCsv, { state: "ready" }> & { isCurrent: () => Promise<boolean> });

function sameFileVersion(before: BigIntStats, after: BigIntStats) {
  return before.dev === after.dev && before.ino === after.ino && before.size === after.size &&
    before.mtimeNs === after.mtimeNs && before.ctimeNs === after.ctimeNs;
}

export async function readStocksCsvSnapshot(path: string | URL): Promise<CsvSnapshot> {
  let bytes: Buffer;
  let version: BigIntStats;
  let fileObserved = false;
  try {
    const before = await stat(path, { bigint: true });
    fileObserved = true;
    if (!before.isFile()) return { state: "error", reason: "read" };
    if (BigInt(Date.now()) - before.mtimeMs < CSV_QUIET_PERIOD_MS) {
      return { state: "changing" };
    }

    bytes = await readFile(path);
    version = await stat(path, { bigint: true });
    if (!sameFileVersion(before, version) || version.size !== BigInt(bytes.length)) {
      return { state: "changing" };
    }
  } catch (error) {
    if (error instanceof Error && "code" in error && error.code === "ENOENT") {
      return fileObserved ? { state: "changing" } : { state: "missing" };
    }
    return { state: "error", reason: "read" };
  }

  const parsed = parseStocksCsv(bytes);
  if (parsed.state !== "ready") return parsed;

  return {
    ...parsed,
    async isCurrent() {
      try {
        return sameFileVersion(version, await stat(path, { bigint: true }));
      } catch {
        return false;
      }
    },
  };
}

export async function readStocksCsv(path: string | URL): Promise<StocksCsv> {
  const snapshot = await readStocksCsvSnapshot(path);
  if (snapshot.state !== "ready") return snapshot;
  const { isCurrent: _isCurrent, ...parsed } = snapshot;
  return parsed;
}

function parseStocksCsv(bytes: Buffer): StocksCsv {
  let text: string;
  try {
    text = new TextDecoder("utf-8", { fatal: true }).decode(bytes);
  } catch {
    return { state: "error", reason: "encoding" };
  }

  if (!text.trim()) return { state: "empty", reason: "no-content" };

  const rows: CsvRow[] = [];
  try {
    parse(text, {
      delimiter: ";",
      skip_empty_lines: true,
      relax_column_count: true,
      relax_quotes: true,
      trim: true,
      on_record(record, { lines }) {
        if (!Array.isArray(record) || !record.every((field: unknown) => typeof field === "string")) {
          throw new TypeError("В записи CSV ожидались строковые поля.");
        }
        rows.push({ record, line: lines });
        return null;
      },
    });
  } catch (error) {
    if (!(error instanceof CsvError)) throw error;
    const line = typeof error.lines === "number" ? error.lines : undefined;
    return { state: "error", reason: "syntax", line };
  }

  const [header, ...data] = rows;
  if (header?.record.length !== 2 || header.record[0] !== "баркод" || header.record[1] !== "остаток") {
    return { state: "error", reason: "header", line: header?.line };
  }
  if (data.length === 0) return { state: "empty", reason: "header-only" };

  const stocks = new Map<string, Stock>();
  const issues: RowIssue[] = [];
  const blockedBarcodes = new Set<string>();

  for (const { record, line } of data) {
    const barcode = record[0]?.trim();
    if (record.length !== 2) {
      issues.push({ code: "column-count", line, barcode: barcode || undefined });
      if (barcode) blockedBarcodes.add(barcode);
      continue;
    }
    if (!barcode) {
      issues.push({ code: "missing-barcode", line });
      continue;
    }

    const value = record[1].trim();
    const amount = Number(value);
    if (!/^\d+$/.test(value) || amount > MAX_WB_STOCK_AMOUNT) {
      issues.push({ code: value ? "invalid-amount" : "missing-amount", line, barcode });
      blockedBarcodes.add(barcode);
      continue;
    }

    const previous = stocks.get(barcode);
    if (previous && previous.amount !== amount) {
      issues.push({ code: "conflicting-amounts", line, barcode });
      blockedBarcodes.add(barcode);
    } else if (!previous) {
      stocks.set(barcode, { barcode, amount });
    }
  }

  for (const barcode of blockedBarcodes) stocks.delete(barcode);

  return { state: "ready", rowsRead: data.length, stocks: [...stocks.values()], issues };
}
