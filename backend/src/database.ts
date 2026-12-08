import { mkdirSync } from "node:fs";
import { dirname, resolve } from "node:path";
import { DatabaseSync } from "node:sqlite";

export const DEFAULT_SQLITE_PATH = "./data/stocks.sqlite";

export function openDatabase(path: string) {
  if (path !== ":memory:") {
    mkdirSync(dirname(resolve(path)), { recursive: true });
  }
  return new DatabaseSync(path);
}
