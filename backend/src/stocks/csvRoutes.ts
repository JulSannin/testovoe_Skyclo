import { basename } from "node:path";
import { Router } from "express";
import { readPagination } from "../pagination.ts";
import { readStocksCsv } from "./readStocksCsv.ts";

type CsvPosition = {
  barcode: string;
  csvAmount: number | null;
  state: "ready" | "error";
  issueCode: string | null;
};

export function createCsvRoutes(path: string) {
  const router = Router();
  let reading: ReturnType<typeof readStocksCsv> | undefined;

  function readSource() {
    reading ??= readStocksCsv(path).finally(() => { reading = undefined; });
    return reading;
  }

  router.use((_request, response, next) => {
    response.set("Cache-Control", "no-store");
    next();
  });

  router.get("/status", async (_request, response) => {
    const source = await readSource();
    const summary = {
      mode: "csv",
      fileName: basename(path),
      rowsRead: 0,
      productCount: 0,
      issueCount: 0,
    };
    if (source.state === "ready") {
      response.json({ ...summary, file: { state: source.state }, rowsRead: source.rowsRead,
        productCount: source.stocks.length, issueCount: source.issues.length });
    } else {
      response.json({ ...summary, file: source });
    }
  });

  router.get("/csv/issues", async (request, response) => {
    const pagination = readPagination(request.query.page, request.query.pageSize);
    if (!pagination) {
      response.status(400).json({ error: "Некорректные параметры пагинации." });
      return;
    }

    const source = await readSource();
    const issues = source.state === "ready" ? source.issues : [];
    const { offset, pageSize } = pagination;
    const items = issues.slice(offset, offset + pageSize).map((issue) => ({
      ...issue, hasProduct: Boolean(issue.barcode), hasRequest: false,
    }));
    response.json({ items, total: issues.length });
  });

  router.get("/products", async (request, response) => {
    const pagination = readPagination(request.query.page, request.query.pageSize);
    const { barcode, state } = request.query;
    if (!pagination || (state !== undefined && state !== "ready" && state !== "error" && state !== "pending")) {
      response.status(400).json({ error: "Некорректные параметры списка товаров." });
      return;
    }

    const source = await readSource();
    if (source.state !== "ready") {
      response.json({ mode: "csv", file: source, items: [], total: 0 });
      return;
    }

    const positions = new Map<string, CsvPosition>();
    for (const { barcode, amount } of source.stocks) {
      positions.set(barcode, { barcode, csvAmount: amount, state: "ready", issueCode: null });
    }
    for (const issue of source.issues) {
      if (issue.barcode && !positions.has(issue.barcode)) {
        positions.set(issue.barcode, { barcode: issue.barcode, csvAmount: null, state: "error", issueCode: issue.code });
      }
    }

    const search = typeof barcode === "string" ? barcode.trim().toLowerCase() : "";
    const rows = [...positions.values()]
      .filter((position) => (!state || position.state === state) && position.barcode.toLowerCase().includes(search))
      .sort((a, b) => a.barcode.localeCompare(b.barcode));
    const { offset, pageSize } = pagination;
    const items = rows.slice(offset, offset + pageSize).map((position) => ({
      ...position, chrtId: null, verifiedAmount: null, verifiedAt: null, uncertain: false, requestId: null,
    }));
    response.json({ mode: "csv", file: { state: source.state }, items, total: rows.length });
  });

  return router;
}
