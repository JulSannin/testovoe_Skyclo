import { Router } from "express";
import type { DatabaseSync } from "node:sqlite";
import { readPagination } from "../pagination.ts";
import type { CompletedRun } from "./runOnce.ts";
import { ACTIVE_RUN_TIMEOUT_MS, initializeSyncSchema } from "./store.ts";

export function createStateRoutes(database: DatabaseSync, configuredScope?: string, configurationError?: string) {
  initializeSyncSchema(database);
  const router = Router();
  const recentScope = database.prepare("SELECT scope FROM sync_runs ORDER BY finished_at DESC LIMIT 1");
  const active = database.prepare(`
    SELECT id, scope, started_at AS startedAt FROM active_sync_runs
    WHERE heartbeat_at >= ? AND (? IS NULL OR scope = ?)
    ORDER BY heartbeat_at DESC LIMIT 1
  `);
  const lastRun = database.prepare("SELECT summary FROM sync_runs WHERE scope = ? ORDER BY finished_at DESC LIMIT 1");
  const lastSuccess = database.prepare(`
    SELECT finished_at AS at FROM sync_runs WHERE scope = ? AND json_extract(summary, '$.status') = 'success'
    ORDER BY finished_at DESC LIMIT 1
  `);
  const lastUpdate = database.prepare("SELECT max(verified_at) AS at FROM verified_stocks WHERE scope = ?");
  const recoveries = database.prepare(`
    SELECT request_id AS requestId, run_id AS runId, verified_at AS verifiedAt FROM stock_retry_events
    WHERE scope = ? ORDER BY request_id DESC LIMIT 50
  `);
  const recentRuns = database.prepare(`
    SELECT id, started_at AS startedAt, json_extract(summary, '$.status') AS status
    FROM sync_runs ORDER BY started_at DESC LIMIT 50
  `);
  const runById = database.prepare("SELECT scope, summary FROM sync_runs WHERE id = ?");
  const hasProduct = database.prepare("SELECT 1 FROM stock_positions WHERE scope = ? AND barcode = ?");
  const hasRequest = database.prepare("SELECT 1 FROM wb_http_attempts WHERE id = ?");
  const productFilter = "WHERE p.scope = ? AND instr(lower(p.barcode), lower(?)) > 0 AND (? IS NULL OR p.state = ?)";
  const countProducts = database.prepare(`SELECT count(*) AS total FROM stock_positions p ${productFilter}`);
  const products = database.prepare(`
    SELECT p.barcode, p.chrt_id AS chrtId, p.csv_amount AS csvAmount, p.state, p.issue_code AS issueCode,
      p.request_id AS requestId, w.amount AS verifiedAmount, w.verified_at AS verifiedAt, w.uncertain
    FROM stock_positions p LEFT JOIN verified_stocks w ON w.scope = p.scope AND w.chrt_id = p.chrt_id
    ${productFilter} ORDER BY p.barcode LIMIT ? OFFSET ?
  `);

  function currentScope() {
    const configured = configuredScope ?? null;
    const current = active.get(Date.now() - ACTIVE_RUN_TIMEOUT_MS, configured, configured);
    const candidate = configured ?? current?.scope ?? recentScope.get()?.scope;
    return { scope: typeof candidate === "string" ? candidate : null, current };
  }

  function readRun(scope: string | null): CompletedRun | null {
    const value = lastRun.get(scope)?.summary;
    return typeof value === "string" ? JSON.parse(value) as CompletedRun : null;
  }

  router.use((_request, response, next) => {
    response.set("Cache-Control", "no-store");
    next();
  });

  router.get("/status", (_request, response) => {
    const { scope, current } = currentScope();
    const result = readRun(scope);
    let completed = null;
    if (result) {
      const { issues, pending, ...summary } = result;
      completed = { ...summary, issueCount: issues?.length ?? 0, pendingCount: pending?.length ?? 0 };
    }
    response.json({
      mode: "wb",
      activeRun: current ? { id: current.id, startedAt: current.startedAt } : null,
      lastRun: completed,
      lastSuccessAt: lastSuccess.get(scope)?.at ?? null,
      lastAcceptedAt: lastUpdate.get(scope)?.at ?? null,
      retryEvents: recoveries.all(scope).reverse(),
      configurationError: configurationError ?? null,
    });
  });

  router.get("/runs", (_request, response) => {
    response.json({ items: recentRuns.all() });
  });

  router.get("/runs/:id/issues", (request, response) => {
    const pagination = readPagination(request.query.page, request.query.pageSize);
    if (!pagination) {
      response.status(400).json({ error: "Некорректные параметры пагинации." });
      return;
    }
    const run = runById.get(request.params.id);
    if (!run || typeof run.summary !== "string") {
      response.status(404).json({ error: "Проход не найден." });
      return;
    }

    const { issues = [] } = JSON.parse(run.summary) as CompletedRun;
    const { offset, pageSize } = pagination;
    const items = issues.slice(offset, offset + pageSize).map((issue) => ({
      ...issue,
      hasProduct: Boolean(issue.barcode && hasProduct.get(run.scope, issue.barcode)),
      hasRequest: "requestId" in issue && issue.requestId !== undefined && Boolean(hasRequest.get(issue.requestId)),
    }));
    response.json({ items, total: issues.length });
  });

  router.get("/products", (request, response) => {
    const pagination = readPagination(request.query.page, request.query.pageSize);
    const { barcode, state } = request.query;
    if (!pagination || (state !== undefined && state !== "ready" && state !== "pending" && state !== "error")) {
      response.status(400).json({ error: "Некорректные параметры списка товаров." });
      return;
    }

    const { scope } = currentScope();
    const file = readRun(scope)?.file ?? null;
    const sourceUnavailable = file !== null && file.state !== "ready";
    const search = typeof barcode === "string" ? barcode.trim() : "";
    const selected = state ?? null;
    const items = products.all(scope, search, selected, selected, pagination.pageSize, pagination.offset).map((row) => ({
      ...row,
      uncertain: row.uncertain === 1,
      csvAmount: sourceUnavailable ? null : row.csvAmount,
      issueCode: sourceUnavailable && row.state === "ready" ? "source-unavailable" : row.issueCode,
    }));
    response.json({
      mode: "wb",
      file,
      items,
      total: countProducts.get(scope, search, selected, selected)?.total ?? 0,
    });
  });

  return router;
}
