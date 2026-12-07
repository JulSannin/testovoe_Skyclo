import { mkdirSync } from "node:fs";
import { dirname, resolve } from "node:path";
import { DatabaseSync } from "node:sqlite";
import express from "express";

const port = Number(process.env.PORT ?? "3000");
if (!Number.isInteger(port) || port < 1 || port > 65535) {
  throw new Error("PORT должен быть целым числом от 1 до 65535.");
}

const databasePath = process.env.SQLITE_PATH || "./data/stocks.sqlite";
if (databasePath !== ":memory:") {
  mkdirSync(dirname(resolve(databasePath)), { recursive: true });
}

const database = new DatabaseSync(databasePath);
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

app.use("/api", (_request, response) => {
  response.status(404).json({ error: "Маршрут API не найден." });
});

app.use(express.static(resolve("dist/frontend")));

const host = "127.0.0.1";
const server = app.listen(port, host, (error) => {
  if (error) {
    database.close();
    console.error(error.message);
    process.exitCode = 1;
    return;
  }

  console.log(`Локальный сервер запущен на http://${host}:${port}`);
});

server.on("close", () => database.close());
