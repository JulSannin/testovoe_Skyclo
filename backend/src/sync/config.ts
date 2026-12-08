import { DEFAULT_SQLITE_PATH } from "../database.ts";

export type SyncConfig = {
  csvPath: string;
  databasePath: string;
  contentUrl: URL;
  marketplaceUrl: URL;
  token: string;
  warehouseId: number;
};

export function readCsvPath(env: NodeJS.ProcessEnv) {
  return env.STOCKS_CSV_PATH?.trim() || "./stocks.csv";
}

export function readSyncConfig(env: NodeJS.ProcessEnv): SyncConfig {
  function required(name: string) {
    const value = env[name]?.trim();
    if (!value) throw new Error(`Укажите ${name} в окружении или .env.`);
    return value;
  }

  function apiUrl(name: string) {
    const url = URL.parse(required(name));
    if (
      !url || !["http:", "https:"].includes(url.protocol) ||
      url.username || url.password || url.search || url.hash
    ) {
      throw new Error(`${name} должен содержать базовый HTTP(S)-адрес API.`);
    }
    url.pathname = `${url.pathname.replace(/\/+$/, "")}/`;
    return url;
  }

  const warehouse = required("WB_WAREHOUSE_ID");
  const warehouseId = Number(warehouse);
  if (!/^\d+$/.test(warehouse) || !Number.isSafeInteger(warehouseId) || warehouseId < 1) {
    throw new Error("WB_WAREHOUSE_ID должен быть положительным целым числом.");
  }

  return {
    csvPath: readCsvPath(env),
    databasePath: env.SQLITE_PATH?.trim() || DEFAULT_SQLITE_PATH,
    contentUrl: apiUrl("WB_CONTENT_API_URL"),
    marketplaceUrl: apiUrl("WB_MARKETPLACE_API_URL"),
    token: required("WB_API_TOKEN"),
    warehouseId,
  };
}
