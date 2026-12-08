import type { DatabaseSync } from "node:sqlite";
import type { WbStock } from "../wb/client.ts";
import type { getStockScope } from "./scope.ts";

export type StockPosition = {
  barcode: string;
  // Undefined keeps the last known mapping. Null clears it after a fresh catalogue lookup.
  chrtId?: number | null;
  csvAmount?: number;
  state: "ready" | "pending" | "error";
  issueCode?: string;
  requestId?: number;
};
type StockRejection = { fingerprint: string; requestId: number };

export const ACTIVE_RUN_TIMEOUT_MS = 15_000;

export function initializeSyncSchema(database: DatabaseSync) {
  database.exec(`
    CREATE TABLE IF NOT EXISTS stock_scopes (
      scope TEXT PRIMARY KEY,
      destination TEXT NOT NULL,
      has_seller_id INTEGER NOT NULL
    ) STRICT;

    CREATE TABLE IF NOT EXISTS verified_stocks (
      scope TEXT NOT NULL,
      chrt_id INTEGER NOT NULL,
      amount INTEGER NOT NULL,
      verified_at TEXT NOT NULL,
      uncertain INTEGER NOT NULL DEFAULT 0,
      PRIMARY KEY (scope, chrt_id)
    ) STRICT;

    CREATE TABLE IF NOT EXISTS sync_runs (
      id TEXT PRIMARY KEY,
      scope TEXT NOT NULL,
      started_at TEXT NOT NULL,
      finished_at TEXT NOT NULL,
      summary TEXT NOT NULL
    ) STRICT;

    CREATE TABLE IF NOT EXISTS sync_cooldowns (
      scope TEXT PRIMARY KEY,
      retry_at INTEGER NOT NULL
    ) STRICT;

    CREATE TABLE IF NOT EXISTS stock_positions (
      scope TEXT NOT NULL,
      barcode TEXT NOT NULL,
      chrt_id INTEGER,
      csv_amount INTEGER,
      state TEXT NOT NULL,
      issue_code TEXT,
      request_id INTEGER,
      PRIMARY KEY (scope, barcode)
    ) STRICT;

    CREATE TABLE IF NOT EXISTS stock_rejections (
      scope TEXT NOT NULL,
      chrt_id INTEGER NOT NULL,
      fingerprint TEXT NOT NULL,
      request_id INTEGER NOT NULL,
      PRIMARY KEY (scope, chrt_id)
    ) STRICT;

    CREATE TABLE IF NOT EXISTS active_sync_runs (
      scope TEXT PRIMARY KEY,
      id TEXT NOT NULL,
      started_at TEXT NOT NULL,
      heartbeat_at INTEGER NOT NULL
    ) STRICT;

    CREATE TABLE IF NOT EXISTS stock_retry_events (
      request_id INTEGER PRIMARY KEY,
      scope TEXT NOT NULL,
      run_id TEXT NOT NULL,
      verified_at TEXT NOT NULL
    ) STRICT;
    CREATE INDEX IF NOT EXISTS stock_retry_events_scope ON stock_retry_events(scope, request_id);
  `);
}

export function createSyncStore(database: DatabaseSync, { key: scope, destination, hasSellerId }: ReturnType<typeof getStockScope>) {
  initializeSyncSchema(database);
  database.prepare(`
    INSERT INTO stock_scopes (scope, destination, has_seller_id) VALUES (?, ?, ?)
    ON CONFLICT (scope) DO NOTHING
  `).run(scope, destination, Number(hasSellerId));

  // An opaque token may belong to any seller at this destination.
  const markUncertain = database.prepare(`
    UPDATE verified_stocks SET uncertain = 1
    WHERE chrt_id IN (SELECT value FROM json_each(?))
      AND scope IN (
        SELECT scope FROM stock_scopes
        WHERE destination = ? AND (scope = ? OR has_seller_id = 0 OR ? = 0)
      )
  `);
  const verify = database.prepare(`
    INSERT INTO verified_stocks (scope, chrt_id, amount, verified_at, uncertain)
    VALUES (?, ?, ?, ?, 0)
    ON CONFLICT (scope, chrt_id) DO UPDATE SET
      amount = excluded.amount, verified_at = excluded.verified_at, uncertain = 0
  `);
  const clearRejections = database.prepare(`
    DELETE FROM stock_rejections WHERE scope = ? AND chrt_id IN (SELECT value FROM json_each(?))
  `);
  const saveRejection = database.prepare(`
    INSERT INTO stock_rejections (scope, chrt_id, fingerprint, request_id) VALUES (?, ?, ?, ?)
    ON CONFLICT (scope, chrt_id) DO UPDATE SET fingerprint = excluded.fingerprint, request_id = excluded.request_id
  `);

  return {
    startRun({ id, startedAt }: { id: string; startedAt: string }) {
      database.prepare(`
        INSERT INTO active_sync_runs (scope, id, started_at, heartbeat_at) VALUES (?, ?, ?, ?)
        ON CONFLICT (scope) DO UPDATE SET
          id = excluded.id, started_at = excluded.started_at, heartbeat_at = excluded.heartbeat_at
      `).run(scope, id, startedAt, Date.now());
    },

    touchRun(id: string) {
      database.prepare("UPDATE active_sync_runs SET heartbeat_at = ? WHERE scope = ? AND id = ?")
        .run(Date.now(), scope, id);
    },

    endRun(id: string) {
      database.prepare("DELETE FROM active_sync_runs WHERE scope = ? AND id = ?").run(scope, id);
    },

    readPendingBarcodes() {
      const rows = database.prepare("SELECT barcode FROM stock_positions WHERE scope = ? AND state = 'pending'").all(scope);
      return new Set(rows.map(({ barcode }) => String(barcode)));
    },

    cooldown() {
      const row = database.prepare("SELECT retry_at FROM sync_cooldowns WHERE scope = ?").get(scope);
      return typeof row?.retry_at === "number" ? row.retry_at : 0;
    },

    deferUntil(retryAt: number) {
      database.prepare(`
        INSERT INTO sync_cooldowns (scope, retry_at) VALUES (?, ?)
        ON CONFLICT (scope) DO UPDATE SET retry_at = max(retry_at, excluded.retry_at)
      `).run(scope, retryAt);
    },

    readVerifiedAmounts() {
      const amounts = new Map<number, number>();
      const rows = database.prepare(`
        SELECT chrt_id, amount FROM verified_stocks WHERE scope = ? AND uncertain = 0
      `).all(scope);
      for (const { chrt_id, amount } of rows) {
        if (typeof chrt_id !== "number" || typeof amount !== "number") {
          throw new Error("SQLite вернула некорректное состояние остатков.");
        }
        amounts.set(chrt_id, amount);
      }
      return amounts;
    },

    readRejections() {
      const rejections = new Map<number, StockRejection>();
      const rows = database.prepare(`
        SELECT chrt_id, fingerprint, request_id FROM stock_rejections WHERE scope = ?
      `).all(scope);
      for (const { chrt_id, fingerprint, request_id } of rows) {
        if (typeof chrt_id === "number" && typeof fingerprint === "string" && typeof request_id === "number") {
          rejections.set(chrt_id, { fingerprint, requestId: request_id });
        }
      }
      return rejections;
    },

    reject(chrtId: number, fingerprint: string, requestId: number) {
      saveRejection.run(scope, chrtId, fingerprint, requestId);
    },

    beforeWrite(chrtIds: number[]) {
      const ids = JSON.stringify(chrtIds);
      markUncertain.run(ids, destination, scope, Number(hasSellerId));
      clearRejections.run(scope, ids);
    },

    confirm(stocks: readonly WbStock[], recovery?: { requestId: number; runId: string }) {
      if (stocks.length === 0) return;
      const verifiedAt = new Date().toISOString();
      database.exec("BEGIN IMMEDIATE");
      try {
        for (const { chrtId, amount } of stocks) verify.run(scope, chrtId, amount, verifiedAt);
        if (recovery) {
          database.prepare(`
            INSERT INTO stock_retry_events (request_id, scope, run_id, verified_at) VALUES (?, ?, ?, ?)
          `).run(recovery.requestId, scope, recovery.runId, verifiedAt);
        }
        database.exec("COMMIT");
      } catch (error) {
        if (database.isTransaction) database.exec("ROLLBACK");
        throw error;
      }
    },

    saveRun(summary: { id: string; startedAt: string; finishedAt: string }, positions?: readonly StockPosition[]) {
      database.exec("BEGIN IMMEDIATE");
      try {
        database.prepare(`
          INSERT INTO sync_runs (id, scope, started_at, finished_at, summary) VALUES (?, ?, ?, ?, ?)
        `).run(summary.id, scope, summary.startedAt, summary.finishedAt, JSON.stringify(summary));
        if (positions) {
          database.prepare(`
            UPDATE stock_positions SET csv_amount = NULL, state = 'ready', issue_code = 'missing-in-export', request_id = NULL
            WHERE scope = ? AND issue_code IS NOT 'missing-in-export'
          `).run(scope);
          const savePosition = database.prepare(`
            INSERT INTO stock_positions (scope, barcode, chrt_id, csv_amount, state, issue_code, request_id)
            VALUES (?, ?, ?, ?, ?, ?, ?)
            ON CONFLICT (scope, barcode) DO UPDATE SET
              chrt_id = CASE WHEN ? THEN stock_positions.chrt_id ELSE excluded.chrt_id END, csv_amount = excluded.csv_amount,
              state = excluded.state, issue_code = excluded.issue_code, request_id = excluded.request_id
          `);
          for (const { barcode, chrtId, csvAmount, state, issueCode, requestId } of positions) {
            savePosition.run(scope, barcode, chrtId ?? null, csvAmount ?? null, state, issueCode ?? null, requestId ?? null,
              Number(chrtId === undefined));
          }
        }
        database.exec("COMMIT");
      } catch (error) {
        if (database.isTransaction) database.exec("ROLLBACK");
        throw error;
      }
    },
  };
}
