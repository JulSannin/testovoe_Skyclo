import { Router } from "express";
import type { DatabaseSync } from "node:sqlite";
import { HTTP_JOURNAL_SCHEMA } from "./journal.ts";

export function createJournalRoutes(database: DatabaseSync) {
  database.exec(HTTP_JOURNAL_SCHEMA);
  const router = Router();
  const filters = "WHERE (? IS NULL OR run_id = ?) AND (? = 0 OR error IS NOT NULL)";
  const fields = `id, run_id AS runId, started_at AS startedAt, duration_ms AS durationMs,
    operation, attempt, method, url, status, error`;
  const list = database.prepare(`SELECT ${fields} FROM wb_http_attempts ${filters} ORDER BY id DESC LIMIT ? OFFSET ?`);
  const count = database.prepare(`SELECT count(*) AS total FROM wb_http_attempts ${filters}`);
  const detail = database.prepare(`
    SELECT ${fields}, request_headers AS requestHeaders, request_body AS requestBody,
      response_headers AS responseHeaders, response_body AS responseBody
    FROM wb_http_attempts WHERE id = ?
  `);

  router.use((_request, response, next) => {
    response.set("Cache-Control", "no-store");
    next();
  });

  router.get("/", (request, response) => {
    const { runId, page: rawPage, pageSize: rawPageSize, errorsOnly } = request.query;
    const page = rawPage === undefined ? 1 : Number(rawPage);
    const pageSize = rawPageSize === undefined ? 50 : Number(rawPageSize);
    if (!Number.isSafeInteger(page) || page < 1 || page > 1_000_000 ||
        !Number.isSafeInteger(pageSize) || pageSize < 1 || pageSize > 100) {
      response.status(400).json({ error: "Некорректные параметры пагинации." });
      return;
    }

    const run = typeof runId === "string" && runId ? runId : null;
    const onlyErrors = Number(errorsOnly === "true");
    response.json({
      items: list.all(run, run, onlyErrors, pageSize, (page - 1) * pageSize),
      total: count.get(run, run, onlyErrors)?.total ?? 0,
    });
  });

  router.get("/:id", (request, response) => {
    const id = Number(request.params.id);
    const row = Number.isSafeInteger(id) && id > 0 ? detail.get(id) : undefined;
    if (!row) {
      response.status(404).json({ error: "Запись журнала не найдена." });
      return;
    }

    response.json({
      ...row,
      requestHeaders: JSON.parse(String(row.requestHeaders)),
      responseHeaders: row.responseHeaders === null ? null : JSON.parse(String(row.responseHeaders)),
    });
  });

  return router;
}
