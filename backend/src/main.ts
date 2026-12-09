import { resolve } from "node:path";
import express from "express";
import { openDatabase } from "./database.ts";
import { readSyncConfig } from "./sync/config.ts";
import type { SyncConfig } from "./sync/config.ts";
import { startSyncSchedule } from "./sync/schedule.ts";
import { getStockScope } from "./sync/scope.ts";
import { createStateRoutes } from "./sync/stateRoutes.ts";
import { createJournalRoutes } from "./wb/journalRoutes.ts";

const port = Number(process.env.PORT ?? "3000");
if (!Number.isInteger(port) || port < 1 || port > 65535) {
  throw new Error("PORT должен быть целым числом от 1 до 65535.");
}

const scheduled = process.argv.includes("--schedule");
let syncConfig: SyncConfig;
try {
  syncConfig = readSyncConfig(process.env);
} catch (error) {
  console.error(error instanceof Error ? error.message : "Синхронизация не настроена.");
  process.exit(1);
}

const database = openDatabase(syncConfig.databasePath);
const healthCheck = database.prepare("SELECT 1");
const app = express();
app.disable("x-powered-by");

app.get("/api/health", (_request, response) => {
  response.set("Cache-Control", "no-store");

  try {
    healthCheck.get();
    response.json({ status: "ok" });
  } catch (error) {
    console.error("Ошибка проверки SQLite", error);
    response.status(503).json({ status: "unavailable" });
  }
});

app.use("/api/requests", createJournalRoutes(database));
app.use("/api", createStateRoutes(database, getStockScope(syncConfig).key));

app.use("/api", (_request, response) => {
  response.status(404).json({ error: "Маршрут API не найден." });
});

const frontend = resolve("dist/frontend");
app.use(express.static(frontend));
app.get(["/products", "/requests"], (_request, response) => {
  response.sendFile("index.html", { root: frontend });
});

const host = "127.0.0.1";
let stopSchedule: (() => Promise<void>) | undefined;
const server = app.listen(port, host, (error) => {
  if (error) {
    database.close();
    console.error(error.message);
    process.exitCode = 1;
    return;
  }

  console.log(`Локальный сервер запущен на http://${host}:${port}`);
  if (scheduled) stopSchedule = startSyncSchedule(syncConfig);
});

server.on("close", () => {
  void stopSchedule?.();
  database.close();
});
