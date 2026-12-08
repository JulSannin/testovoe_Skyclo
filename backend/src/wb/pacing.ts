import type { DatabaseSync } from "node:sqlite";

const REQUEST_GAP_MS = 1_000;

export function createRequestPacing(database: DatabaseSync) {
  database.exec(`
    CREATE TABLE IF NOT EXISTS request_pacing (
      id INTEGER PRIMARY KEY CHECK (id = 1),
      next_request_at INTEGER NOT NULL
    ) STRICT;
  `);
  const read = database.prepare("SELECT next_request_at FROM request_pacing WHERE id = 1");
  const write = database.prepare(`
    INSERT INTO request_pacing (id, next_request_at) VALUES (1, ?)
    ON CONFLICT (id) DO UPDATE SET next_request_at = excluded.next_request_at
  `);
  let monotonicDeadline = 0;

  return {
    waitMs() {
      const { next_request_at: next } = read.get() ?? {};
      const persistedWait = typeof next === "number" ? Math.min(REQUEST_GAP_MS, next - Date.now()) : 0;
      return Math.ceil(Math.max(0, persistedWait, monotonicDeadline - performance.now()));
    },

    noteRequest() {
      write.run(Date.now() + REQUEST_GAP_MS);
      monotonicDeadline = performance.now() + REQUEST_GAP_MS;
    },
  };
}
