import type { DatabaseSync } from "node:sqlite";

export type WbAttempt = {
  operation: string;
  attempt: number;
  startedAt: string;
  durationMs: number;
  method: string;
  url: string;
  headers: Headers;
  body: string;
  status?: number;
  responseHeaders?: Headers;
  responseBody?: string;
  error?: string;
};

export const HTTP_JOURNAL_SCHEMA = `
  CREATE TABLE IF NOT EXISTS wb_http_attempts (
    id INTEGER PRIMARY KEY,
    run_id TEXT NOT NULL,
    operation TEXT NOT NULL,
    attempt INTEGER NOT NULL,
    started_at TEXT NOT NULL,
    duration_ms INTEGER NOT NULL,
    method TEXT NOT NULL,
    url TEXT NOT NULL,
    request_headers TEXT NOT NULL,
    request_body TEXT NOT NULL,
    status INTEGER,
    response_headers TEXT,
    response_body TEXT,
    error TEXT
  ) STRICT;
  CREATE INDEX IF NOT EXISTS wb_http_attempts_run ON wb_http_attempts(run_id, id);
`;

export function createHttpJournal(database: DatabaseSync, runId: string, token: string) {
  database.exec(HTTP_JOURNAL_SCHEMA);
  const insert = database.prepare(`
    INSERT INTO wb_http_attempts (
      run_id, operation, attempt, started_at, duration_ms, method, url, request_headers, request_body,
      status, response_headers, response_body, error
    ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
  `);
  const escapedToken = JSON.stringify(token).slice(1, -1);
  const redact = (text: string) => token === escapedToken
    ? text.replaceAll(token, "[redacted]")
    : text.replaceAll(escapedToken, "[redacted]").replaceAll(token, "[redacted]");

  function safeHeaders(headers: Headers) {
    return JSON.stringify(Object.fromEntries([...headers].map(([key, value]) => [
      redact(key),
      /^(authorization|proxy-authorization|cookie|set-cookie|x-api-key|x-client-secret)$/i.test(key)
        ? "[redacted]" : redact(value),
    ])));
  }

  return {
    record(event: WbAttempt) {
      const result = insert.run(
        runId, event.operation, event.attempt, event.startedAt, event.durationMs,
        event.method, redact(event.url), safeHeaders(event.headers), redact(event.body),
        event.status ?? null,
        event.responseHeaders ? safeHeaders(event.responseHeaders) : null,
        event.responseBody === undefined ? null : redact(event.responseBody),
        event.error ?? null,
      );
      return Number(result.lastInsertRowid);
    },

    markInvalid(id: number) {
      database.prepare("UPDATE wb_http_attempts SET error = 'invalid-response' WHERE id = ?").run(id);
    },
  };
}
