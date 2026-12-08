import { resolve } from "node:path";
import express from "express";
import { DEFAULT_SQLITE_PATH, openDatabase } from "./database.ts";
import { readSyncConfig } from "./sync/config.ts";
import { startSyncSchedule } from "./sync/schedule.ts";
import { createJournalRoutes } from "./wb/journalRoutes.ts";

const port = Number(process.env.PORT ?? "3000");
if (!Number.isInteger(port) || port < 1 || port > 65535) {
  throw new Error("PORT должен быть целым числом от 1 до 65535.");
}

const database = openDatabase(process.env.SQLITE_PATH || DEFAULT_SQLITE_PATH);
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

app.use("/api", (_request, response) => {
  response.status(404).json({ error: "Маршрут API не найден." });
});

app.use(express.static(resolve("dist/frontend")));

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
  if (process.argv.includes("--schedule")) {
    try {
      stopSchedule = startSyncSchedule(readSyncConfig(process.env));
    } catch (error) {
      console.error(error instanceof Error ? error.message : "Синхронизация не настроена.");
    }
  }
});

server.on("close", () => {
  void stopSchedule?.();
  database.close();
});
