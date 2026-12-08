import { createHash, randomUUID } from "node:crypto";
import { tmpdir } from "node:os";
import { join } from "node:path";
import type { DatabaseSync } from "node:sqlite";
import { setTimeout as delay } from "node:timers/promises";
import { openDatabase } from "../database.ts";
import { readStocksCsvSnapshot } from "../stocks/readStocksCsv.ts";
import type { RowIssue, Stock, StocksCsv } from "../stocks/readStocksCsv.ts";
import { createWbClient, WbDeadlineElapsed, WbRequestError } from "../wb/client.ts";
import type { WbStock } from "../wb/client.ts";
import { createHttpJournal } from "../wb/journal.ts";
import { createRequestPacing } from "../wb/pacing.ts";
import { WB_STOCK_BATCH_SIZE } from "../wb/stockLimits.ts";
import type { SyncConfig } from "./config.ts";
import { createRetries, RETRY_BUDGET_MS, RetryDeferred } from "./retry.ts";
import { getStockScope } from "./scope.ts";
import { createSyncStore } from "./store.ts";
import type { StockPosition } from "./store.ts";

type StockIssue = {
  code: "unmapped-barcode" | "ambiguous-barcode" | "conflicting-size-amounts" | "invalid-size-alias" |
    "unverified-stock" | "wb-position-error" | "wb-request-error" | "retry-position-removed" | "retry-position-invalid";
  barcode: string;
  chrtId?: number;
  requestId?: number;
};
type ProposedStock = WbStock & { barcodes: string[] };
type SyncResult = {
  id: string;
  startedAt: string;
  status: "success" | "partial" | "error";
  file: Exclude<StocksCsv, { state: "ready" }> | { state: "ready" };
  rowsRead: number;
  updated: number;
  unchanged: number;
  unconfirmed: number;
  pending: { barcode: string; chrtId?: number }[];
  retryAt?: string;
  issues: (RowIssue | StockIssue)[];
  requestError?: Pick<WbRequestError, "operation" | "reason" | "status">;
};
export type CompletedRun = SyncResult & { finishedAt: string };
type RunIdentity = Pick<SyncResult, "id" | "startedAt">;

class CsvChangedError extends Error {}
class StoppedStockBatch extends Error {}

type StockSource = Awaited<ReturnType<typeof readStocksCsvSnapshot>>;
type ReadySource = Extract<StockSource, { state: "ready" }>;
type RunOptions = { initialSource?: Promise<StockSource>; readSource?: () => Promise<StockSource>; budgetMs?: number };

function planStocks(stocks: Stock[], issues: RowIssue[], mapping: ReadonlyMap<string, number | null>) {
  const planned: ProposedStock[] = [];
  const mappingsIssues: StockIssue[] = [];
  const invalidSizes = new Set<number>();
  const bySize = new Map<number, Stock[]>();

  for (const { barcode } of issues) {
    const chrtId = barcode ? mapping.get(barcode) : undefined;
    if (typeof chrtId === "number") invalidSizes.add(chrtId);
  }

  for (const stock of stocks) {
    const chrtId = mapping.get(stock.barcode);
    if (typeof chrtId !== "number") {
      mappingsIssues.push({ barcode: stock.barcode, code: chrtId === null ? "ambiguous-barcode" : "unmapped-barcode" });
      continue;
    }

    const group = bySize.get(chrtId);
    if (group) group.push(stock);
    else bySize.set(chrtId, [stock]);
  }

  for (const [chrtId, group] of bySize) {
    const amount = group[0].amount;
    const barcodes = group.map((stock) => stock.barcode);
    if (invalidSizes.has(chrtId) || group.some((stock) => stock.amount !== amount)) {
      const code = invalidSizes.has(chrtId) ? "invalid-size-alias" : "conflicting-size-amounts";
      for (const barcode of barcodes) mappingsIssues.push({ code, barcode, chrtId });
      continue;
    }
    planned.push({ chrtId, amount, barcodes });
  }

  return { planned, mappingsIssues };
}

function readPositions(source: ReadySource, mapping: ReadonlyMap<string, number | null> | undefined, result: SyncResult) {
  const positions = new Map<string, StockPosition>();
  const chrtIdFor = (barcode: string) => mapping ? mapping.get(barcode) ?? null : undefined;
  for (const { barcode, amount } of source.stocks) {
    positions.set(barcode, { barcode, csvAmount: amount, chrtId: chrtIdFor(barcode), state: "ready" });
  }
  for (const { barcode, chrtId } of result.pending) {
    const position = positions.get(barcode) ?? { barcode, chrtId };
    positions.set(barcode, { ...position, state: "pending" });
  }
  for (const issue of [...source.issues, ...result.issues]) {
    const { barcode, code: issueCode } = issue;
    if (!barcode) continue;
    const position = positions.get(barcode) ?? { barcode, chrtId: chrtIdFor(barcode) };
    const requestId = "requestId" in issue ? issue.requestId : undefined;
    positions.set(barcode, { ...position, state: "error", issueCode, requestId });
  }
  return [...positions.values()];
}

async function syncStocks(
  config: SyncConfig,
  database: DatabaseSync,
  store: ReturnType<typeof createSyncStore>,
  pacing: ReturnType<typeof createRequestPacing>,
  identity: RunIdentity,
  options: RunOptions,
) {
  const readSource = options.readSource ?? (() => readStocksCsvSnapshot(config.csvPath));
  const source = await (options.initialSource ?? readSource());
  let latestSource = source.state === "ready" ? source : undefined;
  let catalogue: ReadonlyMap<string, number | null> | undefined;
  const result: SyncResult = {
    ...identity,
    status: "error",
    file: source.state === "ready" ? { state: "ready" } : source,
    rowsRead: source.state === "ready" ? source.rowsRead : 0,
    updated: 0,
    unchanged: 0,
    unconfirmed: 0,
    pending: [],
    issues: source.state === "ready" ? [...source.issues] : [],
  };

  if (source.state === "ready" && source.stocks.length > 0) {
    const journal = createHttpJournal(database, result.id, config.token);
    const retries = createRetries(options.budgetMs ?? RETRY_BUDGET_MS, store.cooldown, store.deferUntil);
    const client = createWbClient(config, journal, retries.run, pacing);
    const pendingBarcodes = store.readPendingBarcodes();
    const outstanding = new Map<number, ProposedStock>();
    const checkSource = async () => {
      if (!await source.isCurrent()) throw new CsvChangedError();
    };
    try {
      const { mapping, cardVersions } = await client.readBarcodeMapping();
      await checkSource();
      catalogue = mapping;
      const { planned, mappingsIssues } = planStocks(source.stocks, source.issues, mapping);
      result.issues.push(...mappingsIssues);
      const verified = store.readVerifiedAmounts();
      const rejections = store.readRejections();
      const settings = createHash("sha256")
        .update(JSON.stringify([config.contentUrl.href, config.csvPath, config.token])).digest("hex");

      function fingerprint({ chrtId, amount, barcodes }: ProposedStock) {
        return createHash("sha256")
          .update(JSON.stringify([settings, cardVersions.get(chrtId), amount, [...barcodes].sort()])).digest("hex");
      }

      function reportRejection({ chrtId, barcodes }: ProposedStock, requestId: number) {
        for (const barcode of barcodes) result.issues.push({ code: "wb-position-error", barcode, chrtId, requestId });
      }

      for (const stock of planned) {
        if (verified.get(stock.chrtId) === stock.amount) {
          result.unchanged++;
          continue;
        }
        const rejection = rejections.get(stock.chrtId);
        if (rejection && rejection.fingerprint === fingerprint(stock)) {
          reportRejection(stock, rejection.requestId);
        } else {
          outstanding.set(stock.chrtId, stock);
        }
      }
      const updates = [...outstanding.values()];
      result.unconfirmed = planned.length - result.unchanged;

      async function waitForStableSource(deadline?: number) {
        while (true) {
          const current = await readSource();
          if (current.state !== "changing" && (current.state !== "ready" || await current.isCurrent())) {
            return current;
          }
          result.file = { state: "changing" };
          if (deadline === undefined) throw new CsvChangedError();
          const remaining = Math.floor(deadline - performance.now());
          if (remaining <= 0) throw new WbDeadlineElapsed();
          await delay(Math.min(250, remaining));
          if (performance.now() >= deadline) throw new WbDeadlineElapsed();
        }
      }

      async function refreshBatch(batch: ProposedStock[], deadline?: number) {
        const latest = await waitForStableSource(deadline);
        result.file = latest.state === "ready" ? { state: "ready" } : latest;
        if (latest.state === "error") throw new CsvChangedError();
        const planned = latest.state === "ready" ? planStocks(latest.stocks, latest.issues, mapping).planned : [];
        const quantities = new Map(planned.map((stock) => [stock.chrtId, stock]));
        const observed = new Set(latest.state === "ready" ? [
          ...latest.stocks.map(({ barcode }) => barcode), ...latest.issues.map(({ barcode }) => barcode),
        ] : []);
        const current: ProposedStock[] = [];
        if (latest.state === "ready") latestSource = latest;

        for (const item of batch) {
          if (!outstanding.has(item.chrtId)) continue;
          const replacement = quantities.get(item.chrtId);
          if (replacement) {
            outstanding.set(item.chrtId, replacement);
            current.push(replacement);
          } else {
            outstanding.delete(item.chrtId);
            const code = item.barcodes.some((barcode) => observed.has(barcode))
              ? "retry-position-invalid" : "retry-position-removed";
            for (const barcode of item.barcodes) result.issues.push({ code, barcode, chrtId: item.chrtId });
          }
        }
        return current;
      }

      async function submitBatch(batch: ProposedStock[], diagnostic?: WbRequestError): Promise<void> {
        let sent = batch;
        let delivery: { requestId: number; attemptedAgain: boolean };
        try {
          delivery = await retries.run(async (timing) => {
            const response = await client.writeStocks(async () => {
              if (timing.attempt > 1 || diagnostic) sent = await refreshBatch(batch, timing.deadline);
              else await checkSource();
              if (sent.length === 0) throw new StoppedStockBatch();
              // A failure after sending a request may leave the remote amount changed.
              store.beforeWrite(sent.map(({ chrtId }) => chrtId));
              return sent.map(({ chrtId, amount }) => ({ chrtId, amount }));
            }, timing);
            return { requestId: response.journalId, attemptedAgain: timing.attempt > 1 || diagnostic !== undefined };
          }, diagnostic);
        } catch (error) {
          if (error instanceof StoppedStockBatch) return;
          if (!(error instanceof WbRequestError) || !error.details?.positionConflict) throw error;
          const rejected = new Set(error.details.positionConflict);
          if (rejected.size === 0 && sent.length > 1) {
            const middle = Math.ceil(sent.length / 2);
            await submitBatch(sent.slice(0, middle), error);
            await submitBatch(sent.slice(middle), error);
            return;
          }

          const failed = rejected.size === 0 ? sent : sent.filter(({ chrtId }) => rejected.has(chrtId));
          if (failed.length === 0) throw error;
          for (const stock of failed) {
            outstanding.delete(stock.chrtId);
            store.reject(stock.chrtId, fingerprint(stock), error.details.journalId);
            reportRejection(stock, error.details.journalId);
          }
          const rest = sent.filter(({ chrtId }) => outstanding.has(chrtId));
          if (rest.length) await submitBatch(rest, error);
          return;
        }

        const ids = sent.map(({ chrtId }) => chrtId);
        const actual = await client.readStocks(ids);
        const matched: WbStock[] = [];
        let recovered = false;
        for (const { chrtId, amount, barcodes } of sent) {
          outstanding.delete(chrtId);
          if (actual.get(chrtId) === amount) {
            matched.push({ chrtId, amount });
            recovered ||= delivery.attemptedAgain || barcodes.some((barcode) => pendingBarcodes.has(barcode));
          } else {
            for (const barcode of barcodes) result.issues.push({ code: "unverified-stock", barcode, chrtId });
          }
        }
        store.confirm(matched, recovered ? { requestId: delivery.requestId, runId: result.id } : undefined);
        result.updated += matched.length;
        result.unconfirmed -= matched.length;
      }

      for (let offset = 0; offset < updates.length; offset += WB_STOCK_BATCH_SIZE) {
        await submitBatch(updates.slice(offset, offset + WB_STOCK_BATCH_SIZE));
      }
    } catch (error) {
      if (error instanceof CsvChangedError) {
        if (result.file.state === "ready") result.file = { state: "changing" };
      } else if (error instanceof RetryDeferred) {
        if (!catalogue) {
          result.pending = source.stocks.map(({ barcode }) => ({ barcode }));
          result.unconfirmed = source.stocks.length;
        }
        if (error.retryAt) result.retryAt = new Date(error.retryAt).toISOString();
        if (error.failure) {
          const { operation, reason, status } = error.failure;
          result.requestError = { operation, reason, status };
        }
      } else if (error instanceof WbRequestError) {
        const { operation, reason, status } = error;
        result.requestError = { operation, reason, status };
        const requestId = error.details?.journalId;
        if (!catalogue) {
          result.unconfirmed = source.stocks.length;
          for (const { barcode } of source.stocks) result.issues.push({ code: "wb-request-error", barcode, requestId });
        } else {
          for (const { chrtId, barcodes } of outstanding.values()) {
            for (const barcode of barcodes) result.issues.push({ code: "wb-request-error", barcode, chrtId, requestId });
          }
        }
      } else {
        throw error;
      }

      if (error instanceof CsvChangedError || error instanceof RetryDeferred) {
        for (const { barcodes, chrtId } of outstanding.values()) {
          result.pending.push(...barcodes.map((barcode) => ({ barcode, chrtId })));
        }
      }
    }
  }

  if (result.file.state === "ready" && result.issues.length === 0 && result.pending.length === 0 && !result.requestError) {
    result.status = "success";
  } else if (result.updated > 0 || result.unchanged > 0) {
    result.status = "partial";
  }

  return {
    summary: { ...result, finishedAt: new Date().toISOString() } satisfies CompletedRun,
    positions: latestSource ? readPositions(latestSource, catalogue, result) : undefined,
  };
}

export async function runSyncOnce(config: SyncConfig, options: RunOptions = {}) {
  const scope = getStockScope(config);
  const lockKey = scope.destination;
  const coordinationDirectory = join(tmpdir(), "wb-stock-sync-locks");
  const lock = openDatabase(join(coordinationDirectory, `${lockKey}.sqlite`));
  try {
    try {
      lock.exec("BEGIN IMMEDIATE");
    } catch (error) {
      if (error instanceof Error && "errcode" in error && error.errcode === 5) {
        throw new Error("Синхронизация для этого склада уже запущена.");
      }
      throw error;
    }

    const database = openDatabase(config.databasePath);
    let pacingDatabase: DatabaseSync | undefined;
    try {
      const store = createSyncStore(database, scope);
      pacingDatabase = openDatabase(join(coordinationDirectory, `${lockKey}.pacing.sqlite`));
      const identity = { id: randomUUID(), startedAt: new Date().toISOString() };
      store.startRun(identity);
      const heartbeat = setInterval(() => {
        try {
          store.touchRun(identity.id);
        } catch (error) {
          console.error("Не удалось обновить состояние активного прохода", error);
        }
      }, 5_000);
      heartbeat.unref();
      try {
        const { summary, positions } = await syncStocks(config, database, store, createRequestPacing(pacingDatabase), identity, options);
        store.saveRun(summary, positions);
        return summary;
      } finally {
        clearInterval(heartbeat);
        store.endRun(identity.id);
      }
    } finally {
      pacingDatabase?.close();
      database.close();
    }
  } finally {
    lock.close();
  }
}
